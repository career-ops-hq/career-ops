#!/usr/bin/env node

/**
 * tracker.mjs — SQLite derived index for the applications tracker (RFC #918, phase 1).
 *
 * data/applications.md stays the source of truth. The SQLite DB is a derived
 * index, built and rebuilt from the markdown and from status-log.tsv. Tools and
 * agents READ through the index for schema-validated, model-independent
 * results; all writes keep going to the markdown exactly as today
 * (merge-tracker.mjs, set-status.mjs, hand edits).
 *
 * Status history (`status_events`, read by `history`) and the transition
 * ledger (status-log.tsv, the sibling of the tracker file that set-status.mjs
 * appends to) are one record, not two (#5555; ADR #1754 rule 4). Every sync
 * rebuilds a row's events from the ledger, folded through funnel-velocity.mjs's
 * foldObservations() so `correction` and retraction lines apply. The ledger is
 * authoritative; the table is derived from it, with one exception: a status
 * the ledger does not explain — one changed by hand in applications.md, which
 * writes no ledger row — is recorded as an event the sync observed, dated with
 * the day of that sync. Nothing else holds such an event, so it is the one
 * thing the index adds to the ledger.
 *
 * Safe to delete at any time: the next sync rebuilds every row and every
 * ledger-derived event exactly. The only thing lost is the status changes no
 * ledger row explains (the hand edits above). A row with no ledger rows then
 * starts its history again from its current status, dated with its Date column.
 *
 * Why: at hundreds of rows, a markdown table degrades structurally — encoding
 * corruption propagates, columns drift, a `|` inside a cell shifts every
 * column after it, and agents grepping the table get model-dependent results.
 * The index normalizes on sync (canonical statuses, repaired columns) so every
 * query returns the same rows for every model on every CLI, and corruption is
 * DETECTED at sync time instead of propagating silently.
 *
 * Phase 2 of #918 (DB becomes source of truth, markdown becomes a rendered
 * view) is a separate, explicit per-user opt-in — not implemented here.
 *
 * Zero new dependencies — uses node:sqlite (built into Node; unflagged from 22.13).
 *
 * Usage:
 *   node tracker.mjs sync [--check]             # (re)build applications.db from applications.md
 *                                               # --check: diagnose only, no write; exit 1 if issues found
 *   node tracker.mjs query [--status Applied] [--company acme] [--role designer] [--csv]
 *                          [--since 2026-01-01] [--min-score 4] [--id N] [--limit 20] [--json]
 *   node tracker.mjs history --id N             # status transitions: the ledger's, plus changes only a sync saw
 *   node tracker.mjs history N                  # same read; one bare tracker number
 *   node tracker.mjs export [--out FILE] [--force]  # inverse: applications.db → markdown (stdout by default)
 *                                               # --force: write even when columns would be dropped
 *   node tracker.mjs delete --num N [--expect-row HASH] [--dry-run] # remove one application row from applications.md + reindex
 *
 * query/history auto-resync when applications.md or status-log.tsv changed
 * since the last sync, so the index can never serve stale reads.
 */

import { readFileSync, existsSync, mkdirSync, statSync, accessSync, constants as fsConstants } from 'fs';
import { createHash } from 'crypto';
import { dirname, resolve, join, basename } from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import { format } from 'util';
import { performance } from 'node:perf_hooks';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { localToday } from './lib/local-today.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import {
  resolveColumns, detectColumns, isHeaderRow, isSeparatorRow, LEGACY_COLMAP, firstLinkTarget,
  parseTrackerRow, trackerRowCells, trackerRowIdentity,
} from './tracker-parse.mjs';
import {
  canonicalizeTrackerPath, openTrackerTransaction, assertNotUtf16, readUserText, writeFileAtomic, backupFileAtomically, loadCanonicalStates,
  companiesMatchIgnoringCorporateForm, pathIsInsideCanonical, resolveWorkspaceRoot, resolveWorkspaceRootFor,
  resolveCanonicalState, stripStatusDecoration, statusDateInCell, statusTextAfterDate,
  CLI_EXIT,
} from './tracker-utils.mjs';
import { parseStatusLog, foldObservations } from './funnel-velocity.mjs';
import { trackerDirInWorkspace, workspaceRootAsWritten } from './tracker-utils.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import {
  COMP_FIELDS, compFromReport, isPosted, normalizeCompFields, normalizeSalary, readProfileTarget,
} from './lib/comp-fields.mjs';
import { loadMachineSummary } from './lib/machine-summary.mjs';
import { SHIFT_FIELDS, readShiftFields } from './lib/shift-fields.mjs';
import { payRecord, NO_PAY } from './lib/pay-record.mjs';
import { escapeFormulaCell } from './lib/tsv-formula-escape.mjs';
import { deriveTitleLevel } from './lib/title-level.mjs';

/**
 * Where the derived SQLite index lives for a given tracker.
 *
 * Resolved per call, never at module scope. A module-scope path is the right
 * shape for a CLI — one process, one invocation, env fixed before node starts —
 * and the wrong one the moment the module is IMPORTED: the first importer in a
 * process froze the path for every later one, so a subsequent
 * `process.env.CAREER_OPS_TRACKER_DB = ...` was silently ignored (#3506). The
 * tracker path went the same way for the same reason (#4758): runTracker() now
 * takes both from its caller, and only the CLI branch reads the environment.
 *
 * @param {string} mdPath - The markdown tracker (the source of truth).
 * @param {string} [override] - Explicit index path (CAREER_OPS_TRACKER_DB on the CLI).
 * @returns {string} Absolute or relative path to the derived index.
 */
function resolveDbPath(mdPath, override) {
  return override || (mdPath.endsWith('.md') ? mdPath.slice(0, -3) + '.db' : mdPath + '.db');
}

/**
 * Where the transition ledger lives for a given tracker: the sibling of the
 * tracker file, the same rule set-status.mjs writes by and funnel-velocity.mjs,
 * stats.mjs and followup-cadence.mjs read by. A CAREER_OPS_TRACKER redirect
 * therefore moves the ledger with the tracker.
 *
 * @param {string} mdPath - The markdown tracker.
 * @returns {string} Path to status-log.tsv.
 */
function resolveLedgerPath(mdPath) {
  return join(dirname(mdPath), 'status-log.tsv');
}

/**
 * The index path an importer gets from openDb() with no explicit path: the
 * documented env override, else the db beside the resolved tracker. Read at
 * call time, so an override set after import still holds (#3506).
 */
function defaultDbPath() {
  return resolveDbPath(resolveTrackerPath(getCareerOpsRoot()), process.env.CAREER_OPS_TRACKER_DB);
}

/**
 * How a command stops with a non-zero status. Commands used to call
 * process.exit(), which an importer cannot survive and which skips every
 * `finally` (a held tracker lock included); runTracker() turns this into its
 * return value instead.
 */
class TrackerExit extends Error {
  constructor(code) {
    super(`tracker.mjs exited with ${code}`);
    this.exitCode = code;
  }
}

// templates/states.yml ships with the code, so it is resolved from this module's
// own directory. It used to be a bare relative path, i.e. resolved against
// process.cwd(), which made every tracker.mjs command fail from anywhere but the
// repo root — including the shape the data-root mechanism invites, where you cd
// to your data directory and run the tool out of the checkout (#3508). Third
// variant of #3500: that one looked for this file under the data root, this one
// looked for it under whatever directory the shell happened to be in.
const CODEBASE_ROOT = dirname(fileURLToPath(import.meta.url));
// Debug-only timing output, gated behind CAREER_OPS_DEBUG=1 so normal runs are
// unchanged and no new stderr appears for users.
const DEBUG = process.env.CAREER_OPS_DEBUG === '1';
const STATES_PATH = join(CODEBASE_ROOT, 'templates/states.yml');
const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|------|---------|------|-------|--------|-----|--------|-------|';

// The nine fields the index stores as real columns, keyed by the field name
// tracker-parse.mjs's column map uses. Everything else a header declares
// (Location, Via, URL, a user's own column) is carried through the round-trip
// by POSITION in `applications.extras` instead of being widened into the
// schema — see the export section (#3703).
const SCHEMA_FIELDS = {
  num: 'id', date: 'date', company: 'company', role: 'role', score: 'score',
  status: 'status', pdf: 'pdf', report: 'report', notes: 'notes',
};

// Bumped whenever the derived index gains data an older sync did not record.
// ensureFresh() rebuilds on a mismatch, so a db written before `extras` and
// the stored header existed cannot serve an export that would silently drop
// the columns it never captured. 3: status_events are rebuilt from the
// ledger and carry a `source` (#5555). 4: the comp_*, salary_* and pay_* columns
// are filled from each report; an index a release without them re-synced is
// stamped 3 with the columns present but empty. 5: the shared Machine Summary
// reader (#8734) reads four-backtick and indented fences the old one skipped,
// so an index stamped 4 can hold null pay for a report that states it. 6: each
// row records its own # cell in `num_cell`, which tells a duplicate row from
// the one whose id it takes over (#9101). 7: a dated Status cell
// (`Applied 2026-08-03`) is read as the state it names, so an index stamped 6
// can hold it as Evaluated. 8: the shift_* columns are filled from each report.
// 9: a lead generation role no longer has the level Lead, so an index stamped 8
// can hold it as Lead.
const SCHEMA_VERSION = '9';

// Where a status_events row came from. Only 'ledger' rows are derived; the
// other two exist because a sync saw them and nothing else recorded them.
//   ledger  — from status-log.tsv; rebuilt on every sync
//   tracker — the status the first sync saw on a row the ledger has nothing
//             for, dated with the row's Date column
//   sync    — a status change no ledger row explains (a hand edit in
//             applications.md), dated with the day of the sync that saw it
const EVENT_SOURCES = { ledger: 'ledger', tracker: 'tracker', sync: 'sync' };

// ── node:sqlite loading ─────────────────────────────────────────────

async function loadSqlite(ctx) {
  // node:sqlite is stable in behavior but still flagged experimental in some
  // Node lines — silence only that one warning, leave everything else alone.
  const origEmit = process.emitWarning;
  process.emitWarning = (warning, ...args) => {
    const text = typeof warning === 'string' ? warning : warning?.message || '';
    if (text.includes('SQLite is an experimental feature')) return;
    return origEmit.call(process, warning, ...args);
  };
  try {
    const { DatabaseSync } = await import('node:sqlite');
    return DatabaseSync;
  } catch {
    ctx.error('Error: node:sqlite is not available. tracker.mjs needs Node >= 22.13 (you are on ' + process.version + ').');
    ctx.error('The markdown tracker keeps working without it — the index is optional.');
    throw new TrackerExit(1);
  } finally {
    process.emitWarning = origEmit; // the warning fires at import time — safe to restore here
  }
}

export function openDb(DatabaseSync, path = defaultDbPath()) {
  mkdirSync(dirname(path) || '.', { recursive: true });
  // No file yet, or an empty one: SQLite reads both as a database with no
  // schema. Looked at before the open, which creates the file.
  let isNewDb;
  try {
    isNewDb = statSync(path).size === 0;
  } catch (err) {
    isNewDb = err?.code === 'ENOENT';
  }
  const db = new DatabaseSync(path);
  // A schema step can throw against a db some other version or tool left
  // behind (an `applications` table without `status` fails the index below).
  // The caller never receives the handle then, so close it here: in-process,
  // an open handle outlives the failure, and on Windows it also keeps the
  // file from being deleted.
  try {
    // Wait up to 5s for a lock instead of throwing SQLITE_BUSY on the first
    // contention. The index is read by concurrent callers — a CLI query, a
    // `set-status` write and the Go TUI dashboard can all hit the same db at
    // once — and the default busy_timeout of 0 makes any overlap fail instantly.
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA foreign_keys = ON'); // SQLite ignores REFERENCES without this
    // A new index gets its whole schema in ONE transaction. Run statement by
    // statement, the six below are six commits, and every commit flushes the
    // rollback journal and the database to disk: 18 to 24 synchronous flushes,
    // depending on the platform, before a single row is indexed. On a slow disk
    // that is most of what building an index costs. On windows-latest, whose
    // %TEMP% is on the slow C: drive, it is what now and then kept the writers
    // in tests/tracker-writer-lock.test.mjs that rebuild the index running past
    // the harness's 10s budget, while the writers that never open SQLite (one
    // flush each) always made it (#5514). An existing index keeps the
    // statement-by-statement path: each IF NOT EXISTS is then a no-op that
    // writes and flushes nothing, and a statement that does migrate an old
    // index still waits out a busy lock, which it would not do inside a
    // transaction that began as a read. A throw before the COMMIT is rolled
    // back by the close in the catch below.
    if (isNewDb) db.exec('BEGIN IMMEDIATE');
    db.exec(`
      CREATE TABLE IF NOT EXISTS applications (
        id      INTEGER PRIMARY KEY,
        pos     INTEGER NOT NULL,
        date    TEXT NOT NULL,
        company TEXT NOT NULL,
        role    TEXT NOT NULL,
        score   TEXT NOT NULL DEFAULT '—',
        status  TEXT NOT NULL,
        pdf     TEXT NOT NULL DEFAULT '❌',
        report  TEXT NOT NULL DEFAULT '—',
        notes   TEXT NOT NULL DEFAULT '',
        -- Cells of columns the schema has no field for, keyed by their index in
        -- the source row's split by pipe. JSON object, '{}' when the layout is
        -- the canonical nine columns.
        extras  TEXT NOT NULL DEFAULT '{}',
        -- The row's # cell as written, which is not its id when the number is a
        -- duplicate or malformed. NULL on a row indexed before the column existed.
        num_cell TEXT
      );
      CREATE TABLE IF NOT EXISTS status_events (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL REFERENCES applications(id),
        status TEXT NOT NULL,
        date   TEXT NOT NULL,
        -- ledger | tracker | sync, see EVENT_SOURCES.
        source TEXT NOT NULL DEFAULT 'sync'
      );
      CREATE TABLE IF NOT EXISTS meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_apps_status ON applications(status);
      CREATE INDEX IF NOT EXISTS idx_apps_company ON applications(company);
      CREATE INDEX IF NOT EXISTS idx_events_app ON status_events(app_id);
    `);
    if (isNewDb) {
      // The pay columns join the one schema transaction; a new index has no rows to refill.
      migrateCompColumns(db);
      db.exec('COMMIT');
    }
    // CREATE TABLE IF NOT EXISTS leaves a db built by an older version alone, so
    // a column added after the fact has to be migrated in explicitly. Cheap and
    // idempotent; the rows are refilled by the next sync either way.
    const columns = db.prepare('PRAGMA table_info(applications)').all().map(c => c.name);
    if (!columns.includes('extras')) {
      db.exec("ALTER TABLE applications ADD COLUMN extras TEXT NOT NULL DEFAULT '{}'");
    }
    // Checked again under the write lock: a second opener that read the old
    // columns waits here, and must then find num_cell rather than add it twice.
    if (!columns.includes('num_cell')) {
      db.exec('BEGIN IMMEDIATE');
      const added = db.prepare('PRAGMA table_info(applications)').all().some(c => c.name === 'num_cell');
      if (!added) db.exec('ALTER TABLE applications ADD COLUMN num_cell TEXT');
      db.exec('COMMIT');
    }
    // Before #5555 every event was an observation: the first one per row the
    // status the first sync saw, each later one a change a sync saw. Labelled
    // that way, the next sync replaces the ones the ledger explains and keeps
    // the rest, which are the only record of a hand edit.
    const eventColumns = db.prepare('PRAGMA table_info(status_events)').all().map(c => c.name);
    if (!eventColumns.includes('source')) {
      db.exec("ALTER TABLE status_events ADD COLUMN source TEXT NOT NULL DEFAULT 'sync'");
      db.exec("UPDATE status_events SET source = 'tracker' WHERE id IN (SELECT MIN(id) FROM status_events GROUP BY app_id)");
    }
    // Columns just added are empty, so the sync hash goes with them and the next
    // query resyncs. One transaction: a second opener waits out the lock and finds
    // the columns, and a crash cannot leave the columns added with the hash kept.
    if (!isNewDb && missingCompColumns(db).length > 0) {
      db.exec('BEGIN IMMEDIATE');
      if (migrateCompColumns(db)) db.exec("DELETE FROM meta WHERE key = 'md_sha256'");
      db.exec('COMMIT');
    }
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

const COMP_COLUMN_TYPES = {
  comp_min: 'REAL', comp_max: 'REAL', comp_currency: 'TEXT', comp_period: 'TEXT',
  comp_type: 'TEXT', comp_source: 'TEXT',
};

/**
 * Normalised salary (lib/comp-fields.mjs normalizeSalary: annual, profile
 * currency, base where an OTE split is stated) and the first-class pay record
 * (lib/pay-record.mjs), then the stated shift (lib/shift-fields.mjs, #8281), all
 * derived from each report's Machine Summary on every sync.
 */
export const SALARY_COLUMN_TYPES = {
  salary_min: 'REAL', salary_max: 'REAL', salary_mid: 'REAL', salary_currency: 'TEXT',
  salary_basis: 'TEXT',
  pay_min: 'REAL', pay_max: 'REAL', pay_mid: 'REAL', pay_currency: 'TEXT',
  pay_usd_min: 'REAL', pay_usd_max: 'REAL', pay_usd_mid: 'REAL', pay_fx_source: 'TEXT', pay_fx_date: 'TEXT',
  period_original: 'TEXT', pay_type: 'TEXT', pay_source: 'TEXT', pay_raw: 'TEXT',
  comp_cited: 'TEXT', salary_flags: 'TEXT',
  shift_class: 'TEXT', shift_start: 'TEXT', shift_end: 'TEXT', shift_weekend: 'TEXT',
  shift_employment: 'TEXT', shift_fte: 'REAL', shift_raw: 'TEXT',
};
export const SALARY_COLUMNS = Object.keys(SALARY_COLUMN_TYPES);
const PAY_KEYS = ['pay_min', 'pay_max', 'pay_mid', 'pay_currency', 'pay_usd_min', 'pay_usd_max', 'pay_usd_mid', 'pay_fx_source', 'pay_fx_date', 'period_original', 'pay_type', 'pay_source', 'pay_raw'];

/**
 * Add the pay and title_level columns to an index created before they existed. Idempotent:
 * only missing columns are added, so it runs on every open. Returns the number
 * of columns added; the rows are refilled by the next sync.
 */
export function migrateCompColumns(db) {
  const missing = missingCompColumns(db);
  for (const [col, type] of missing) db.exec(`ALTER TABLE applications ADD COLUMN ${col} ${type}`);
  return missing.length;
}

function missingCompColumns(db) {
  const have = new Set(db.prepare('PRAGMA table_info(applications)').all().map((c) => c.name));
  const wanted = [...COMP_FIELDS.map((col) => [col, COMP_COLUMN_TYPES[col]]), ...Object.entries(SALARY_COLUMN_TYPES), ['title_level', 'TEXT']];
  return wanted.filter(([col]) => !have.has(col));
}

/** comp_*, salary_*, pay_* and shift_* values for one tracker row from its report, in COMP_FIELDS then SALARY_COLUMNS order. */
export function payForReport(reportCell, { profile, mdPath = resolveTrackerPath(getCareerOpsRoot()), lookup = reportLookup(mdPath) } = {}) {
  const path = reportFileFor(reportCell, lookup);
  let md = null;
  if (path) {
    try { md = readFileSync(path, 'utf-8'); } catch { md = null; }
  }
  const ms = md ? loadMachineSummary(md) : null;
  const shift = md ? readShiftFields(md) : null;
  let fields = ms ? normalizeCompFields(ms) : null;
  let text = typeof ms?.advertised_comp === 'string' ? ms.advertised_comp : '';
  let statedPeriod;
  // The scorer writes advertised_comp but not always comp_source: read the
  // posted figure with the report parser. Market figures never become pay.
  if (md && !(fields && isPosted(fields.comp_source))) {
    const found = compFromReport(md);
    if (found.status === 'parsed' && found.fields) {
      fields = found.fields;
      text = text || found.evidence?.[0] || '';
      // The evidence can be a whole line; keep the period of the range the parser chose.
      statedPeriod = found.statedPeriod ?? null;
    }
  }
  const target = profile ?? { currency: 'USD', fxRates: {} };
  const salary = normalizeSalary(fields, { currency: target.currency, fxRates: target.fxRates, text });
  const pay = (fields && payRecord(fields, { text, statedPeriod, derivedOn: localToday() })) || NO_PAY;
  return [
    ...COMP_FIELDS.map((k) => (fields ? fields[k] : null)),
    salary ? salary.min : null,
    salary ? salary.max : null,
    salary ? salary.mid : null,
    salary ? salary.currency : null,
    salary ? salary.basis : null,
    ...PAY_KEYS.map((k) => (pay[k] === '' ? null : pay[k] ?? null)),
    salary ? salary.cited : null,
    salary ? salary.flags.join(',') : null,
    // A hand edit can leave a list or a boolean here, which SQLite cannot bind.
    ...SHIFT_FIELDS.map((k) => (['string', 'number'].includes(typeof shift?.[k]) ? shift[k] : null)),
  ];
}

// Where a tracker's report links are looked up: the folders a link may be
// relative to, in the order tried, and the folders a report may be in. In a
// linked data/ that keeps its workspace (see resolveWorkspaceRoot), the real
// folder comes first, then the tracker's folder in that workspace. Worked out
// once for all rows.
function reportLookup(mdPath) {
  const dataRoot = getCareerOpsRoot();
  return {
    bases: [...new Set([dirname(mdPath), trackerDirInWorkspace(mdPath), dataRoot])],
    roots: [...new Set([workspaceRootAsWritten(mdPath), resolveWorkspaceRoot(mdPath), dataRoot])],
  };
}

// The report cell is a markdown link, relative to the tracker file
// (`../reports/...`) or to the data root (`reports/...`).
function reportFileFor(reportCell, { bases, roots }) {
  const target = firstLinkTarget(reportCell);
  if (!target || !/\.md$/i.test(target)) return null;
  // The report cell is user-editable: only a file inside the workspace is read,
  // symlinks resolved.
  for (const base of bases) {
    const p = resolve(base, target);
    if (existsSync(p)) return roots.some((root) => pathIsInsideCanonical(p, root)) ? p : null;
  }
  return null;
}

/**
 * Fingerprint of every input the derived pay columns read besides the tracker:
 * each linked report (size, mtime, ctime and whether it can be read) and the
 * profile currency and FX rates. sync stores it; ensureFresh compares it, so a
 * changed report or rate, or a report that could not be read at sync time,
 * rebuilds the pay columns. One stat per distinct report link per query.
 */
function payInputsHash(reportCells, mdPath, profile = readProfileTarget()) {
  const h = createHash('sha256');
  h.update(JSON.stringify([profile.currency, Object.entries(profile.fxRates).sort()]));
  const lookup = reportLookup(mdPath);
  for (const cell of [...new Set(reportCells)].sort()) {
    let state = '';
    if (firstLinkTarget(cell)) {
      const file = reportFileFor(cell, lookup);
      state = 'missing';
      if (file) {
        try {
          const st = statSync(file);
          let readable = 'r';
          try { accessSync(file, fsConstants.R_OK); } catch { readable = 'x'; }
          state = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${readable}`;
        } catch { /* stays missing */ }
      }
    }
    h.update(`\n${cell}\t${state}`);
  }
  return h.digest('hex');
}

// ── Canonical states (templates/states.yml is the source of truth) ──

function loadStates(ctx) {
  if (!existsSync(STATES_PATH)) {
    // No longer "run from the career-ops root" advice: the path is anchored to
    // the module, so a miss here is a broken install, not a wrong cwd.
    ctx.error(`Error: ${STATES_PATH} not found — cannot validate statuses (broken install: templates/states.yml ships with career-ops).`);
    throw new TrackerExit(1);
  }
  const doc = loadYaml(readFileSync(STATES_PATH, 'utf-8'));
  const labels = [];
  for (const s of doc?.states || []) {
    if (s?.label) labels.push(s.label);
  }
  // The shape parseStatusLog() and normalizeStatus() resolve states against.
  return { labels, canonical: loadCanonicalStates(STATES_PATH) };
}

// Resolve a Status cell to its canonical label, or null. Through the shared
// reader, so every dated shape it knows (`Applied - 2026-08-03`, `Applied on
// 2026-08-03`, `Rejected, 2026-09-01`, `2026-10-01 Rejected`) indexes as the
// state the rest of the codebase reads it as, not as Evaluated (#9264).
function normalizeStatus(raw, states) {
  if (!raw) return null;
  return resolveCanonicalState(stripStatusDecoration(raw), states.canonical);
}

const SCORE_RE = /^\*{0,2}(\d+(?:\.\d+)?\/5)\*{0,2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseApplicationId(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// Mojibake left by a UTF-8 → GBK → UTF-8 round trip: an em-dash cell becomes
// "鈥?" / "鈥�" variants. Only short placeholder cells are repaired — free-text
// notes are preserved as-is rather than risk corrupting real content.
function repairPlaceholder(cell) {
  if (/^鈥.{0,2}$/.test(cell) || cell === '�') return '—';
  return cell;
}

// ── Markdown parsing ────────────────────────────────────────────────

/**
 * Locate the tracker's header and separator lines, and the labels they declare.
 *
 * Recorded so `export` can rebuild the table it READ rather than the table it
 * assumes. Before #3703 the read side mapped columns by name and the write side
 * emitted nine fixed ones, so a Location/Via/URL column survived every query and
 * vanished on export — silently, over the user's own tracker with `--out`.
 *
 * TWO detection passes, and the second one matters. `isHeaderRow` only fires
 * when the alias table resolves the FULL schema, so a header career-ops cannot
 * name — a Spanish `| # | Fecha | Empresa | Puesto | Puntuación | Estado | … |`,
 * where `puntuación` and `estado` are absent from tracker-aliases.json — records
 * no layout at all and exports as the English default (PR #3794 review). Falling
 * back to the markdown SHAPE (the line above the first separator row) records
 * the header verbatim whether or not its labels can be resolved; field placement
 * still comes from `detectColumns`/LEGACY_COLMAP, exactly as the read side does,
 * so an unresolvable header round-trips as text without ever being trusted as a
 * column map.
 *
 * @param {string[]} lines - All lines of the tracker markdown, pre-trimmed.
 * @returns {{header: string, separator: string|null, labels: string[],
 *   headerIndex: number, separatorIndex: number|null}|null}
 *   null when the file holds no table at all.
 */
function detectLayout(lines) {
  const at = (i) => {
    const separatorIndex = isSeparatorRow(lines[i + 1] ?? '') ? i + 1 : null;
    return {
      header: lines[i],
      separator: separatorIndex === null ? null : lines[separatorIndex],
      labels: headerLabels(lines[i]),
      headerIndex: i,
      separatorIndex,
    };
  };
  for (let i = 0; i < lines.length; i++) if (isHeaderRow(lines[i])) return at(i);
  for (let i = 1; i < lines.length; i++) {
    if (isSeparatorRow(lines[i]) && lines[i - 1].startsWith('|')) return at(i - 1);
  }
  return null;
}

/**
 * Column labels of a table row, in `split('|')` order minus the padding cells.
 * Index 0 of the returned array is column index 1, matching the column maps.
 *
 * @param {string} row - A trimmed markdown table row.
 * @returns {string[]}
 */
function headerLabels(row) {
  const parts = row.split('|').map(c => c.trim());
  const cells = parts.slice(1);
  if (cells.length && cells[cells.length - 1] === '' && row.endsWith('|')) cells.pop();
  return cells;
}

function parseMarkdownRows(text, diag) {
  // Line endings are part of the file, not of the table: splitting on '\n' and
  // joining the export back with '\n' silently rewrote a CRLF tracker to LF
  // (PR #3794 review). Remember the dominant ending and restore it on export.
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  // TWO views of the same file, and the split is deliberate.
  //
  // `lines` is trimmed and drives DETECTION and parsing: resolveColumns needs a
  // line that starts with '|' and detectLayout used to trim on its own, so an
  // indented table gave the legacy map on READ and the real map on WRITE —
  // cells landed a column off (Berlin in Role, Applied in PDF) on a layout the
  // reader had never accepted in the first place.
  //
  // `raw` keeps the file's own whitespace and drives what is REPLAYED. The
  // prologue and epilogue are prose the export copies rather than renders, so
  // trimming them dropped a user's indentation and trailing spaces — a quiet
  // edit, since nothing in the loss list could see it (PR #3794 review).
  const raw = text.split('\n').map(l => l.replace(/\r$/, ''));
  const lines = raw.map(l => l.trim());
  // Map columns by header name (tracker-parse.mjs, #954) so a customized layout
  // (e.g. an inserted Location column) can't shift Score into Status. Falls back
  // to the legacy fixed 9-column layout when no header row is found.
  const colmap = resolveColumns(lines);
  const layout = detectLayout(lines);
  // Expected `split('|')` width: leading empty cell + one per column + the
  // trailing empty cell. Taken from the HEADER when there is one, not from the
  // highest mapped index: a header whose last column is one no field claims
  // (a user's own `| … | Notes | Priority |`) makes every row look one cell too
  // wide, and the stray-pipe fold below then swallows that column into notes.
  const width = layout ? layout.labels.length + 2 : Math.max(...Object.values(colmap)) + 2;
  // Column indices the nine schema fields occupy; everything else in a row is
  // carried through the round-trip positionally (see SCHEMA_FIELDS).
  const schemaIndices = new Set(Object.keys(SCHEMA_FIELDS).map(k => colmap[k]).filter(i => i != null));
  const rows = [];
  // Every line index the rebuilt table accounts for: the header, the separator,
  // and each row that became an indexed application. What is left INSIDE the
  // table's span is content export cannot place (see collectStructure).
  const consumed = new Set();
  if (layout) {
    consumed.add(layout.headerIndex);
    if (layout.separatorIndex !== null) consumed.add(layout.separatorIndex);
  }
  // Where a SECOND table begins. Markdown cannot start one without a fresh
  // separator row, so that (or a second header row) is the precise signal —
  // blank lines and prose between rows do not change the columns and must not
  // trip it. Rows below that point were indexed against the FIRST table's
  // header, so a forced export re-emitted an archived row under the active
  // table's columns, inventing an empty URL cell for it (PR #3794 review).
  // They stay in the index; they are reported rather than rebuilt.
  let secondaryFrom = null;
  for (let index = 0; index < lines.length; index++) {
    const t = lines[index];
    if (!t.startsWith('|')) continue;
    let parts = t.split('|').map(c => c.trim());
    if (parts.length < 3) continue; // needs at least one real cell
    // A hand-edited row need not end with a pipe. The stray-pipe fold below and
    // the extras loop both count the trailing empty part a closed row carries,
    // so give an unclosed row the same shape instead of reading it one cell
    // short (CodeRabbit review on #9704).
    if (!t.endsWith('|')) parts.push('');
    const isStructure = index === layout?.headerIndex || isHeaderRow(t) || isSeparatorRow(t);
    if (isStructure && layout && index > (layout.separatorIndex ?? layout.headerIndex)
        && secondaryFrom === null) {
      secondaryFrom = rows.length;
    }
    if (index === layout?.headerIndex) continue;
    if ((parts[colmap.num] ?? '') === '#' || isHeaderRow(t) || /^[-: ]*$/.test(parts.join(''))) continue; // header / separator
    // A pipe typed into a free-text cell splits it into extra cells, and every
    // column to its right moves one place. Notes is the column users type prose
    // into, so the extra cells are folded back there and the columns the header
    // declares to the right of Notes keep their own values: without that, a
    // note reading "asked about C|C++" put the URL in Notes and the note's tail
    // in URL, and sync still called the file clean. The legacy headerless
    // layout has no column after Notes, so its extra cells all land in Notes,
    // which is what the old notes-last-only guard did.
    // A row below a second table's header belongs to that table, not to the
    // layout this fold is sized on: folding it on the first table's Notes index
    // would rewrite cells the row never had, and counting it as a stray pipe
    // reports the user's second table as corruption (#9745 review).
    if (secondaryFrom === null && colmap.notes != null && parts.length > width) {
      const trailing = (width - 2) - colmap.notes; // real cells right of Notes
      const tailStart = parts.length - 1 - trailing;
      if (trailing >= 0 && tailStart > colmap.notes) {
        parts = [
          ...parts.slice(0, colmap.notes),
          parts.slice(colmap.notes, tailStart).join(' | '),
          ...parts.slice(tailStart),
        ];
        // The fold is not conditional on diagnostics being collected; only the
        // count of folded rows is (CodeRabbit review on #9704).
        if (diag) {
          diag.strayPipes++;
          // The row itself, not just the count: the diagnostic is the fix the
          // user acts on, and "3 rows" does not say which three (#9704 review).
          diag.strayPipeRows.push({ num: (parts[colmap.num] ?? '').trim(), line: t.length > 160 ? `${t.slice(0, 157)}...` : t });
        }
      }
    }
    // A row still wider than the header could not be folded: no Notes column to
    // put the extra cells in (a user's own layout), or the header puts more
    // columns right of Notes than the row has. Every column after the stray
    // pipe is shifted, so it is corruption like any other and belongs in the
    // diagnostics rather than in a clean bill of health. Rows below a second
    // table's header are indexed against the FIRST table's columns by design,
    // so they are not counted here.
    if (secondaryFrom === null && parts.length > width && diag) diag.raggedRows++;
    const at = (k) => (colmap[k] != null ? (parts[colmap[k]] ?? '') : '');
    // Last index holding a real cell. `parts` carries the trailing empty part
    // whether or not the row ended with a pipe, because an unclosed one was
    // given it above.
    const lastCell = parts.length - 2;
    const extras = {};
    for (let i = 1; i <= lastCell; i++) {
      if (schemaIndices.has(i)) continue;
      if (parts[i]) extras[i] = parts[i]; // empty cells re-materialize as '' on export
    }
    consumed.add(index);
    rows.push({
      cells: [at('num'), at('date'), at('company'), at('role'), at('score'), at('status'), at('pdf'), at('report'), at('notes')],
      extras,
    });
  }
  return {
    rows,
    layout: layout && { ...layout, ...collectStructure(raw, consumed), eol, secondaryFrom },
  };
}

/**
 * Split the file around the table export rebuilds.
 *
 * `export` used to emit a fixed skeleton — the literal title `# Applications
 * Tracker`, the header, the separator, the rows — so `--out data/applications.md`
 * deleted a localized title, any legend or preamble, an `## Archive` section and
 * any trailing note, and the drop gate never saw it because it only counted
 * cells past the header width (PR #3794 review).
 *
 * Everything BEFORE the table and everything AFTER it is recorded verbatim and
 * replayed on export. Everything left INSIDE the table's span — a heading
 * between two tables, a second table's header and separator — is content the
 * rebuilt single table genuinely cannot hold: it is reported as a drop and
 * gated behind `--force`, rather than being replayed into a layout it does not
 * belong to (the second table's rows are indexed against the FIRST table's
 * columns, so re-emitting its structure would frame a shifted row as intact).
 *
 * @param {string[]} lines - RAW lines of the tracker (whitespace intact): these
 *   are replayed verbatim, not re-rendered.
 * @param {Set<number>} consumed - Line indices the rebuilt table reproduces.
 * @returns {{prologue: string[], epilogue: string[], interior: string[]}}
 */
function collectStructure(lines, consumed) {
  const indices = [...consumed].sort((a, b) => a - b);
  if (indices.length === 0) return { prologue: [], epilogue: [], interior: [] };
  const first = indices[0];
  const last = indices[indices.length - 1];
  // Blank lines count too. Excluding them would put a "silently dropped" line
  // back into a function written to end silent drops — the blank line that
  // separates a tracker from a section below it is exactly the kind of
  // structure a user notices missing.
  const interior = [];
  for (let i = first + 1; i < last; i++) if (!consumed.has(i)) interior.push(lines[i]);
  return { prologue: lines.slice(0, first), epilogue: lines.slice(last + 1), interior };
}

// Digits without leading zeros, as a string: Number() can read two different
// long numbers as the same one.
const plainDigits = (value) => (/^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : null);

// The number in a trimmed table row's # cell, or null for a header, a separator
// or a cell that is not all digits (`42abc` is not #42). A pipe typed in Notes
// is folded first: with Notes left of #, the raw split has the number in the
// wrong place. A row too short to fold is read as split.
function rowNumber(t, colmap) {
  const cells = trackerRowCells(t, colmap) ?? t.split('|').map((c) => c.trim());
  const cell = cells[colmap.num] ?? '';
  return plainDigits(cell);
}

// Remove the one table row whose `#` cell equals `num`, preserving the rest of
// the file (header, separators, spacing, other rows) byte-for-byte. Pure.
//
// A tracker can carry the same `#` on two rows (a hand edit, a bad merge). The
// old version removed all of them; now two or more matches remove nothing, the
// way set-status fails closed on the same ambiguity (#1704). `expectRow`, a
// trackerRowIdentity hash, picks one of them, and also refuses a single match
// that no longer hashes the same, so the row deleted is the row reviewed.
//
// Returns { removed, matches, selected, report, newContent }: `matches` lists
// every row carrying the number as { identity, date, company, role } (identity
// is null for a row too short to parse), `selected` counts those left after the
// `expectRow` filter, `identity` is the removed row's hash, and `report` is the removed row's Report cell so callers
// can surface the now-orphaned report file.
export function removeRowByNum(content, num, { expectRow = null } = {}) {
  const target = plainDigits(String(num).trim());
  const lines = content.split('\n');
  // Header-aware report-column lookup (#954) — fixed index 7 read the wrong
  // cell on customized layouts (e.g. with a Location column).
  // Trimmed for detection, raw for output: resolveColumns needs a line that
  // starts with '|', so an indented table resolved to the legacy map here while
  // the filter below matched on the trimmed line — the read/write split fixed in
  // parseMarkdownRows (PR #3794 review). Lines are still emitted byte-for-byte.
  const colmap = resolveColumns(lines.map(l => l.trim()));
  const matches = [];
  lines.forEach((line, lineIdx) => {
    const t = line.trim();
    if (!t.startsWith('|')) return; // non-table line
    if (target === null || rowNumber(t, colmap) !== target) return;
    const row = parseTrackerRow(t, colmap);
    matches.push({
      lineIdx,
      identity: row ? trackerRowIdentity(row) : null,
      date: row?.date ?? '',
      company: row?.company ?? '',
      role: row?.role ?? '',
      report: (row ? row.report : t.split('|')[colmap.report]?.trim()) || null,
    });
  });
  const picked = expectRow === null ? matches : matches.filter((m) => m.identity === expectRow);
  const listed = matches.map(({ identity, date, company, role }) => ({ identity, date, company, role }));
  if (picked.length !== 1) {
    return { removed: false, matches: listed, selected: picked.length, report: null, newContent: content };
  }
  const [hit] = picked;
  return {
    removed: true,
    matches: listed,
    selected: 1,
    identity: hit.identity,
    report: hit.report,
    newContent: lines.filter((_, i) => i !== hit.lineIdx).join('\n'),
  };
}

// Parse + normalize the markdown into index-ready rows. The markdown itself is
// never modified — normalization lives only in the derived index, and the
// diagnostics tell the user what to fix at the source (normalize-statuses.mjs,
// dedup-tracker.mjs).
function parseTracker(states, content) {
  const diag = { mojibake: 0, scoreInStatus: 0, unknownStatus: 0, badId: 0, badDate: 0, strayPipes: 0 };
  diag.strayPipeRows = [];
  diag.raggedRows = 0;
  const { rows, layout } = parseMarkdownRows(content.toString('utf-8'), diag);

  const usedIds = new Set();
  let maxId = 0;
  const apps = [];

  for (const { cells, extras } of rows) {
    let [idRaw, date, company, role, score, status, pdf, report, notes] = cells;

    const before = [score, pdf, report].join('|');
    score = repairPlaceholder(score);
    pdf = repairPlaceholder(pdf);
    report = repairPlaceholder(report);
    if ([score, pdf, report].join('|') !== before) diag.mojibake++;

    // Score sitting in the status column (column drift)
    const scoreInStatus = status.match(SCORE_RE);
    if (scoreInStatus) {
      if (!SCORE_RE.test(score)) score = scoreInStatus[1];
      status = 'Evaluated';
      diag.scoreInStatus++;
    }

    const canonical = normalizeStatus(status, states);
    if (!canonical) {
      notes = notes ? `${notes} [sync: original status "${status}"]` : `[sync: original status "${status}"]`;
      status = 'Evaluated';
      diag.unknownStatus++;
    } else {
      // A date (`Applied - 2026-08-03`) or text after it (`Applied 2026-08-03
      // via referral`) is no part of the state. Keep the cell in Notes, as for
      // an unknown status, so export does not drop the date or the text. A
      // cell with neither (`applied`, an alias, `**Applied**`) loses nothing,
      // and its Notes stay as the user wrote them.
      if (statusDateInCell(status) || statusTextAfterDate(status)) {
        notes = notes ? `${notes} [sync: original status "${status}"]` : `[sync: original status "${status}"]`;
      }
      status = canonical;
    }

    let id = parseApplicationId(idRaw);
    if (id === null || usedIds.has(id)) {
      id = 0; // assign after the pass, once maxId is known
      diag.badId++;
    } else {
      usedIds.add(id);
      if (id > maxId) maxId = id;
    }

    if (!DATE_RE.test(date)) diag.badDate++; // kept as-is — flagged, not destroyed

    apps.push({
      id, pos: apps.length, numCell: idRaw, date, company, role, score: score || '—', status,
      pdf: pdf || '❌', report: report || '—', notes, extras: JSON.stringify(extras),
      // Ledger rows name a row by the number in its # cell. A number the index
      // assigned is not that, so such a row never claims ledger history.
      ledgerKey: id !== 0,
    });
  }
  for (const app of apps) if (app.id === 0) app.id = ++maxId;

  return { apps, diag, layout };
}

// Also before an index is reused: one made from a UTF-16 tracker holds no rows.
function readTrackerBytes(ctx) {
  const content = readFileSync(ctx.mdPath);
  assertNotUtf16(ctx.mdPath, content);
  return content;
}

function mdHash(content) {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * The transition ledger, parsed. A tracker without one is normal (set-status
 * has never run, or the user edits by hand only): every list comes back empty.
 *
 * @returns {{hash: string, observations: object[], unparseable: object[]}}
 *   `hash` is '' when there is no ledger, so ensureFresh() sees one appear.
 */
function readLedger(states, ctx) {
  const path = ctx.ledgerPath();
  if (!existsSync(path)) return { hash: '', observations: [], unparseable: [] };
  const content = readFileSync(path, 'utf-8');
  const { observations, unparseable } = parseStatusLog(content, states.canonical);
  return { hash: createHash('sha256').update(content).digest('hex'), observations, unparseable };
}

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/**
 * One row's status history: the events the ledger derives, merged with the
 * observations only a sync made (#5555).
 *
 * - Ledger events are the row's folded timeline (foldObservations(), so
 *   corrections and retractions apply), preceded by the state the earliest
 *   ledger line moved FROM, dated with the row's Date column. That start event
 *   is what a first sync records for the row, so deleting the index and syncing
 *   again gives the same history.
 * - Every stored observation is merged in by date. Where two neighbouring
 *   events carry the same status they are one state, so the run collapses to
 *   one event, the ledger's when it has one: a pre-#5555 event the sync dated
 *   after its ledger line is replaced by that line. An observation with no
 *   same-status neighbour stays, including a hand edit that reverts to a state
 *   the ledger reached earlier (Interview → Offer by hand → Interview by hand).
 * - When the tracker's status is not the last event, nothing explains it: it
 *   is recorded as an observation, dated `today` (or, on a row with no events
 *   yet, with its Date column). Dated today, it sorts after the events it
 *   followed on every later sync, so it is written once and keeps its date.
 *
 * @param {{date: string, status: string}} app - The indexed row.
 * @param {object[]} observations - This row's parseStatusLog() observations.
 * @param {{to: string, date: string}[]} timeline - This row's foldObservations() timeline.
 * @param {{status: string, date: string, source: string}[]} observed - This row's
 *   stored 'tracker'/'sync' events, oldest first.
 * @param {string} today - Local YYYY-MM-DD (#3070).
 * @returns {{status: string, date: string, source: string}[]} Events, oldest first.
 */
function buildStatusHistory(app, observations, timeline, observed, today) {
  const rowDate = DATE_RE.test(app.date) ? app.date : null;
  // Sorted the way foldObservations() sorts, so "earliest" means the same thing.
  const first = [...observations].sort(byDate)[0];
  const start = first?.from ?? null;

  // Each event sorts by date, then `rank`; stable otherwise. On one day: the
  // first status a sync saw, the ledger's start, transitions, then changes a
  // sync saw — except one a same-day ledger line moved away FROM, which
  // happened before that line and sorts just ahead of it.
  const ranked = [];
  // A change a sync saw TO the start state precedes the ledger and carries the
  // day it was seen; the row's Date column would misdate it.
  if (start && !observed.some(e => e.source === EVENT_SOURCES.sync && e.status === start)) {
    const date = rowDate && rowDate <= first.date ? rowDate : first.date;
    ranked.push({ status: start, date, source: EVENT_SOURCES.ledger, rank: 1 });
  }
  for (const t of timeline) ranked.push({ status: t.to, date: t.date, source: EVENT_SOURCES.ledger, rank: 3 });
  for (const e of observed) {
    if (e.source === EVENT_SOURCES.tracker) { ranked.push({ ...e, rank: 0 }); continue; }
    const leftSameDay = observations.some(o => o.from === e.status && o.date === e.date);
    ranked.push({ ...e, rank: leftSameDay ? 2 : 4 });
  }
  ranked.sort((a, b) => byDate(a, b) || a.rank - b.rank);

  // Collapse runs of one status, keeping the ledger's event (else the first).
  const events = [];
  for (const { status, date, source } of ranked) {
    const prev = events[events.length - 1];
    if (prev?.status !== status) events.push({ status, date, source });
    else if (prev.source !== EVENT_SOURCES.ledger && source === EVENT_SOURCES.ledger) {
      events[events.length - 1] = { status, date, source };
    }
  }

  const last = events.length ? events[events.length - 1].status : null;
  if (app.status !== last) {
    events.push(events.length === 0
      ? { status: app.status, date: rowDate ?? today, source: EVENT_SOURCES.tracker }
      : { status: app.status, date: today, source: EVENT_SOURCES.sync });
  }
  return events;
}

// ── Sync (markdown → derived index) ─────────────────────────────────

/**
 * Pairs each row of this sync with the row it was in the previous one, so the
 * events only a sync observed follow the application rather than its id
 * (#9101). A duplicate or malformed # gets an id past the highest number in the
 * file, and that id changes whenever the highest number does.
 *
 * Each step looks only at the rows the steps before it left unpaired.
 *
 * 1. Same number, date, company and role, when both sides have equally many
 *    such rows; those pair in file order. With a different count, one of them
 *    left or arrived and nothing says which. The number is the parsed one, and
 *    a malformed # cell compares as written.
 * 2. Same date, company and role, when each such row's number is now the id the
 *    index gave the row in its place: `export --out` writes the ids into the
 *    # cells. Rows indexed before `num_cell` existed have no number on record,
 *    so for them equal counts are enough.
 * 3. Every cell the same but Status, when exactly one row on each side has
 *    them. Deleting one of two rows alike in number, date, company and role
 *    leaves unequal counts, and the other cells tell which one stayed. Not
 *    before steps 1 and 2: an export or a Notes edit can make one row read like
 *    the other one did.
 * 4. Same number, company and role, when exactly one row on each side has them:
 *    a corrected date.
 * 5. Same number, date and either company or role, when that number belongs to
 *    one row on both sides: a corrected company or role. The number alone is
 *    not enough, since a deleted row's number can go to a new application.
 *
 * A previous row left unpaired has gone from the tracker or cannot be told
 * apart from another, and its events are dropped rather than given to a
 * different application.
 *
 * @param {{id: number, num_cell: string|null, date: string, company: string, role: string, score: string, pdf: string, report: string, notes: string, extras: string}[]} previous
 *   The indexed rows before this sync, in file order.
 * @param {{id: number, numCell: string, date: string, company: string, role: string, score: string, pdf: string, report: string, notes: string, extras: string}[]} apps
 *   This sync's rows, in file order.
 * @returns {Map<number, number>} This sync's id → the previous id of that row.
 */
function pairPreviousRows(previous, apps) {
  const numberOf = (numCell) => parseApplicationId(numCell) ?? numCell;
  const previousOf = new Map();
  const paired = new Set();
  const pair = (a, p) => {
    previousOf.set(a.id, p.id);
    paired.add(p.id);
  };
  // Groups the unpaired rows of both sides by `keyOf`, and pairs a group in
  // file order when both sides have equally many rows and `accept` agrees.
  const pairGroups = (keyOf, accept) => {
    const groups = new Map();
    const add = (side, row, numCell) => {
      const key = JSON.stringify(keyOf(row, numberOf(numCell)));
      if (!groups.has(key)) groups.set(key, { before: [], now: [] });
      groups.get(key)[side].push(row);
    };
    for (const p of previous) if (!paired.has(p.id)) add('before', p, p.num_cell);
    for (const a of apps) if (!previousOf.has(a.id)) add('now', a, a.numCell);
    for (const { before, now } of groups.values()) {
      if (before.length !== now.length || !accept(before, now)) continue;
      now.forEach((a, i) => pair(a, before[i]));
    }
  };

  pairGroups((row, number) => [number, row.date, row.company, row.role], () => true);
  pairGroups((row) => [row.date, row.company, row.role], (before, now) =>
    now.every((a, i) => before[i].num_cell === null || numberOf(a.numCell) === before[i].id));
  pairGroups((row) => [row.num_cell ?? row.numCell, row.date, row.company, row.role, row.score, row.pdf, row.report, row.notes, row.extras],
    (before) => before.length === 1);
  pairGroups((row, number) => [number, row.company, row.role], (before) => before.length === 1);

  const countNumbers = (cells) => {
    const counts = new Map();
    for (const n of cells.map(parseApplicationId)) if (n !== null) counts.set(n, (counts.get(n) ?? 0) + 1);
    return counts;
  };
  const previousCounts = countNumbers(previous.map(p => p.num_cell));
  const counts = countNumbers(apps.map(a => a.numCell));
  const ownsUniqueNumber = (numCell, id, numberCounts) => parseApplicationId(numCell) === id && numberCounts.get(id) === 1;
  const previousById = new Map(previous.map(p => [p.id, p]));
  for (const a of apps) {
    const p = previousById.get(a.id);
    if (!p || previousOf.has(a.id) || paired.has(p.id)) continue;
    if (a.date === p.date && (a.company === p.company || a.role === p.role)
      && ownsUniqueNumber(a.numCell, a.id, counts) && ownsUniqueNumber(p.num_cell, p.id, previousCounts)) pair(a, p);
  }
  return previousOf;
}

function reportDiagnostics(diag, ctx) {
  // Counters only. `strayPipeRows` holds the rows themselves, and adding an
  // array to a number turns the total into a string: a clean file summed to
  // "00" (reported as corrupt) and a folded row to "1[object Object]0",
  // which `sync --check` read as zero and passed (CodeRabbit review, #9745).
  const total = Object.values(diag).filter(v => typeof v === 'number').reduce((a, b) => a + b, 0);
  if (total === 0) {
    ctx.error('No corruption detected — index matches the markdown cleanly.');
    return 0;
  }
  ctx.error(`Corruption detected in ${ctx.mdPath} (normalized in the index only — the markdown is untouched):`);
  if (diag.mojibake) ctx.error(`  ${diag.mojibake} mojibake placeholder cell(s)`);
  if (diag.scoreInStatus) ctx.error(`  ${diag.scoreInStatus} score(s) sitting in the status column`);
  if (diag.unknownStatus) ctx.error(`  ${diag.unknownStatus} non-canonical status(es), indexed as Evaluated (original kept in notes)`);
  if (diag.badId) ctx.error(`  ${diag.badId} missing/malformed/duplicate id(s), reassigned in the index`);
  if (diag.badDate) ctx.error(`  ${diag.badDate} malformed date(s), kept as-is`);
  if (diag.strayPipes) {
    ctx.error(`  ${diag.strayPipes} row(s) with stray pipes, folded into notes:`);
    const shown = diag.strayPipeRows.slice(0, 10);
    for (const row of shown) ctx.error(`    #${row.num}: ${row.line}`);
    if (diag.strayPipeRows.length > shown.length) {
      ctx.error(`    ... and ${diag.strayPipeRows.length - shown.length} more`);
    }
  }
  if (diag.raggedRows) ctx.error(`  ${diag.raggedRows} row(s) have more cells than the header, so a column after the extra cell is shifted — check the row for a stray pipe`);
  ctx.error('Fix at the source with `node normalize-statuses.mjs` / `node dedup-tracker.mjs`, then re-sync.');
  return total;
}

// The rebuild itself, inside syncIndex()'s transaction. The tracker is read once,
// so the rows and the hash that marks the index fresh come from the same bytes.
function rebuildIndex(db, states, ctx) {
  const content = readTrackerBytes(ctx);
  const { apps, diag, layout } = parseTracker(states, content);
  const parsedAt = performance.now();
  const ledger = readLedger(states, ctx);
  const timelines = foldObservations(ledger.observations);
  const ledgeredAt = performance.now();
  const observationsByNum = new Map();
  for (const obs of ledger.observations) {
    if (!observationsByNum.has(obs.num)) observationsByNum.set(obs.num, []);
    observationsByNum.get(obs.num).push(obs);
  }
  // LOCAL calendar day (#3070). This dates a status change no ledger row
  // explains, and such an event is the one part of the index a resync does NOT
  // rebuild — it persists across syncs, carried from row to row by
  // pairPreviousRows(), so a wrong day is written once and then sticks.
  const today = localToday();

  // Taken before any report is read, so a report edited mid-sync reads as changed next time.
  const payProfile = readProfileTarget();
  const payInputs = payInputsHash(apps.map((a) => a.report), ctx.mdPath, payProfile);

  // The observations only a sync made, read before the rebuild and handed to
  // the row they belong to (see pairPreviousRows). Rows that left the
  // markdown lose their events (the index never outlives its source).
  const previous = db.prepare('SELECT id, num_cell, date, company, role, score, pdf, report, notes, extras FROM applications ORDER BY pos').all();
  const observedByPrevious = new Map();
  for (const { app_id, status, date, source } of db.prepare("SELECT app_id, status, date, source FROM status_events WHERE source <> 'ledger' ORDER BY id").all()) {
    if (!observedByPrevious.has(app_id)) observedByPrevious.set(app_id, []);
    observedByPrevious.get(app_id).push({ status, date, source });
  }
  const previousOf = pairPreviousRows(previous, apps);
  db.exec('DELETE FROM status_events');
  db.exec('DELETE FROM applications');

  const derivedCols = [...COMP_FIELDS, ...SALARY_COLUMNS, 'title_level'];
  const insertApp = db.prepare(`INSERT INTO applications (id, pos, num_cell, date, company, role, score, status, pdf, report, notes, extras, ${derivedCols.join(', ')}) VALUES (${Array(12 + derivedCols.length).fill('?').join(', ')})`);
  const payCtx = { profile: payProfile, mdPath: ctx.mdPath, lookup: reportLookup(ctx.mdPath) };
  for (const a of apps) insertApp.run(a.id, a.pos, a.numCell, a.date, a.company, a.role, a.score, a.status, a.pdf, a.report, a.notes, a.extras, ...payForReport(a.report, payCtx), deriveTitleLevel(a.role) || null);

  // Status history, rebuilt per row from the ledger plus the observations
  // only a sync made (see buildStatusHistory).
  const insertEvent = db.prepare('INSERT INTO status_events (app_id, status, date, source) VALUES (?, ?, ?, ?)');
  for (const a of apps) {
    const events = buildStatusHistory(
      a,
      a.ledgerKey ? observationsByNum.get(a.id) ?? [] : [],
      a.ledgerKey ? timelines.get(a.id) ?? [] : [],
      observedByPrevious.get(previousOf.get(a.id)) ?? [],
      today,
    );
    for (const e of events) insertEvent.run(a.id, e.status, e.date, e.source);
  }

  const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  setMeta.run('md_sha256', mdHash(content));
  setMeta.run('ledger_sha256', ledger.hash);
  setMeta.run('schema_version', SCHEMA_VERSION);
  setMeta.run('pay_inputs_sha256', payInputs);
  // The source layout, so export rebuilds this FILE rather than the default
  // skeleton: the header and separator it read, the lines around the table,
  // the lines inside it that no rebuilt table can hold, and the line ending.
  // Empty strings mean "no table in the source", which exports as the
  // canonical nine columns under the default title.
  setMeta.run('md_header', layout?.header ?? '');
  setMeta.run('md_separator', layout?.separator ?? '');
  setMeta.run('md_prologue', JSON.stringify(layout?.prologue ?? []));
  setMeta.run('md_epilogue', JSON.stringify(layout?.epilogue ?? []));
  setMeta.run('md_interior', JSON.stringify(layout?.interior ?? []));
  setMeta.run('md_eol', layout?.eol ?? '\n');
  // pos of the first indexed row that belongs to a LATER table, or '' when
  // every row belongs to the one export rebuilds.
  setMeta.run('md_secondary_from', layout?.secondaryFrom == null ? '' : String(layout.secondaryFrom));
  return { apps, diag, ledger, parsedAt, ledgeredAt };
}

function syncIndex(db, states, ctx) {
  const rebuildStarted = performance.now();
  // IMMEDIATE, before anything is read. A sync that read the tracker first and
  // then waited for the lock would write those rows over the index of a newer
  // file. And a transaction that starts with a read fails at once with
  // SQLITE_BUSY when another sync wrote before its first write, where this one
  // waits out busy_timeout.
  db.exec('BEGIN IMMEDIATE');
  db.exec('PRAGMA defer_foreign_keys = ON'); // full rebuild — FKs settle at commit
  let rebuilt;
  try {
    rebuilt = rebuildIndex(db, states, ctx);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const committedAt = performance.now();
  const { apps, diag, ledger, parsedAt, ledgeredAt } = rebuilt;
  if (DEBUG) {
    ctx.error(`tracker.mjs sync: indexed ${apps.length} applications in ${Math.round(committedAt - rebuildStarted)}ms `
      + `(parse ${Math.round(parsedAt - rebuildStarted)}ms, ledger ${Math.round(ledgeredAt - parsedAt)}ms, write ${Math.round(committedAt - ledgeredAt)}ms)`);
  }
  return { apps, diag, ledger };
}

async function sync(args, ctx) {
  if (!existsSync(ctx.mdPath)) {
    ctx.error(`Error: ${ctx.mdPath} not found — nothing to index.`);
    throw new TrackerExit(1);
  }
  const states = loadStates(ctx);

  if (args.includes('--check')) {
    const { apps, diag } = parseTracker(states, readTrackerBytes(ctx));
    ctx.error(`Parsed ${apps.length} data rows from ${ctx.mdPath}`);
    const issues = reportDiagnostics(diag, ctx);
    ctx.error('(--check — no index written)');
    return issues > 0 ? 1 : 0;
  }

  const DatabaseSync = await loadSqlite(ctx);
  const db = ctx.openDb(DatabaseSync);
  const { apps, diag, ledger } = syncIndex(db, states, ctx);
  ctx.error(`Indexed ${apps.length} applications from ${ctx.mdPath} into ${ctx.dbPath()}`);
  if (ledger.unparseable.length) {
    // Not corruption in the tracker, so not part of reportDiagnostics() and
    // not a --check failure; but the history of those rows is short of them.
    ctx.error(`Warning: ${ledger.unparseable.length} line(s) of ${ctx.ledgerPath()} could not be parsed and are not in any row's history:`);
    for (const u of ledger.unparseable) ctx.error(`  line ${u.line}: ${u.reason}`);
  }
  reportDiagnostics(diag, ctx);
}

// query/history must never serve stale reads: if the markdown or the ledger
// changed since the last sync (or was never synced), rebuild the index first.
// The ledger counts on its own: a `correction` line changes a row's history
// without touching applications.md.
function ensureFresh(db, states, ctx) {
  if (!existsSync(ctx.mdPath)) {
    ctx.error(`Error: ${ctx.mdPath} not found — the index has no source of truth to read from.`);
    throw new TrackerExit(1);
  }
  const synced = db.prepare('SELECT value FROM meta WHERE key = ?').get('md_sha256');
  // The schema version is part of freshness, not just the content hash: a db
  // written before `extras`/`md_header` existed matches the hash while missing
  // the columns an export needs, which is exactly the silent drop #3703 is
  // about. A version mismatch forces the rebuild that fills them in.
  const version = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version');
  const ledger = db.prepare('SELECT value FROM meta WHERE key = ?').get('ledger_sha256');
  // The pay columns also depend on each linked report and the profile's FX
  // rates, which the tracker hash does not see.
  const payInputs = db.prepare('SELECT value FROM meta WHERE key = ?').get('pay_inputs_sha256');
  if (synced && synced.value === mdHash(readTrackerBytes(ctx)) && version?.value === SCHEMA_VERSION
      && ledger?.value === readLedger(states, ctx).hash
      && payInputs?.value === payInputsHash(db.prepare('SELECT report FROM applications').all().map((r) => r.report), ctx.mdPath)) return;
  ctx.error(`(index stale — resyncing from ${ctx.mdPath})`);
  syncIndex(db, states, ctx);
}

// ── Query helpers ───────────────────────────────────────────────────

function flagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1] !== undefined && !args[idx + 1].startsWith('--')) return args[idx + 1];
  const kv = args.find(a => a.startsWith(flag + '='));
  return kv ? kv.split('=').slice(1).join('=') : null;
}

// A pipe inside a cell would split the row; a newline would end it.
const cleanCell = (v) => String(v ?? '').replace(/\|/g, '│').replace(/\r?\n/g, ' ');

function rowToMarkdown(r) {
  return `| ${r.id} | ${cleanCell(r.date)} | ${cleanCell(r.company)} | ${cleanCell(r.role)} | ${cleanCell(r.score)} | ${cleanCell(r.status)} | ${cleanCell(r.pdf)} | ${cleanCell(r.report)} | ${cleanCell(r.notes)} |`;
}

// A spreadsheet sorts and filters on values, so `query --csv` parses the score,
// PDF and report cells out of their markdown.
const CSV_COLUMNS = [
  ['id', (r) => r.id],
  ['date', (r) => r.date],
  ['company', (r) => r.company],
  ['role', (r) => r.role],
  ['score', (r) => csvScore(r.score)],
  ['status', (r) => r.status],
  ['pdf', (r) => (String(r.pdf ?? '').includes('✅') ? 'yes' : 'no')],
  ['report', (r) => csvReport(r.report)],
  ['notes', (r) => r.notes],
];

function csvScore(cell) {
  const m = String(cell ?? '').replace(/\*\*/g, '').trim().match(/^(\d+(?:[.,]\d+)?)(?:\/5)?(?:\s.*)?$/);
  return m ? Number(m[1].replace(',', '.')) : '';
}

function csvReport(cell) {
  const text = String(cell ?? '').trim();
  return firstLinkTarget(text) ?? (text === '—' || text === '-' ? '' : text);
}

function csvField(value) {
  const cell = escapeFormulaCell(value);
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

function rowToCsv(r) {
  return CSV_COLUMNS.map(([, read]) => csvField(read(r))).join(',');
}

async function query(args, ctx) {
  if (args.includes('--csv') && args.includes('--json')) {
    ctx.error('Error: --csv and --json are two output formats; pass one');
    throw new TrackerExit(1);
  }

  const DatabaseSync = await loadSqlite(ctx);
  const db = ctx.openDb(DatabaseSync);
  const states = loadStates(ctx);
  ensureFresh(db, states, ctx);

  const where = [];
  const params = [];
  const status = flagValue(args, '--status');
  if (status) {
    const canonical = normalizeStatus(status, states);
    if (!canonical) { ctx.error(`Error: unknown status "${status}". Canonical: ${states.labels.join(', ')}`); throw new TrackerExit(1); }
    where.push('status = ?'); params.push(canonical);
  }
  // Applied in JS after the other predicates. SQL LIKE misses a row when the
  // query only adds a legal suffix ("Acme Labs, Inc." vs "Acme Labs"). The
  // suffix rule is the same one set-status uses. A word that is not a
  // corporate form still has to be a substring, so "Acme Robotics" does not
  // match "Acme Labs".
  const company = flagValue(args, '--company');
  const role = flagValue(args, '--role');
  // Role is filtered in JS too: SQL LIKE folds only ASCII case, and `%` / `_` in the
  // query would act as wildcards, so "Ingénieur" missed "INGÉNIEUR" and "100%" matched anything.
  const since = flagValue(args, '--since');
  if (since) {
    if (!DATE_RE.test(since)) { ctx.error('Error: --since must be YYYY-MM-DD'); throw new TrackerExit(1); }
    where.push('date >= ?'); params.push(since);
  }
  if (args.some(arg => arg === '--min-score' || arg.startsWith('--min-score='))) {
    const raw = flagValue(args, '--min-score') ?? '';
    const minScore = raw.trim() === '' ? NaN : Number(raw);
    if (!(minScore >= 0 && minScore <= 5)) { ctx.error('Error: --min-score must be a number from 0 to 5'); throw new TrackerExit(1); }
    const scoreText = "REPLACE(TRIM(score, '*'), ',', '.')";
    where.push(`${scoreText} GLOB '[0-9]*' AND CAST(${scoreText} AS REAL) >= ?`); params.push(minScore);
  }
  const idRaw = flagValue(args, '--id');
  if (args.some(arg => arg === '--id' || arg.startsWith('--id='))) {
    const id = parseApplicationId(idRaw);
    if (id === null) { ctx.error('Error: --id must be a positive integer'); throw new TrackerExit(1); }
    where.push('id = ?'); params.push(id);
  }

  let sql = `SELECT id, date, company, role, score, status, pdf, report, notes, ${[...COMP_FIELDS, ...SALARY_COLUMNS, 'title_level'].join(', ')} FROM applications`
    + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC';
  // parseInt read `--limit abc`, `--limit -1` and `--limit ""` as no limit and
  // printed every row at exit 0, and `--limit 1.5` as 1, while `--limit=` was
  // refused. A given --limit must be a positive integer, the same rule as --id.
  let limit = 0;
  if (args.some(arg => arg === '--limit' || arg.startsWith('--limit='))) {
    limit = parseApplicationId(flagValue(args, '--limit'));
    if (limit === null) { ctx.error('Error: --limit must be a positive integer'); throw new TrackerExit(1); }
  }
  // Limit after the company filter. A SQL LIMIT taken first can hide the
  // suffix match behind a page of unrelated substring hits, or drop it when
  // the LIKE matches nothing.
  if (!company && !role && limit > 0) { sql += ' LIMIT ?'; params.push(limit); }

  let rows = db.prepare(sql).all(...params);
  // NFKC first: a name typed precomposed and the same name stored decomposed (macOS)
  // are one name.
  // ς -> σ: toLowerCase picks the final form by position, so the same letters would otherwise
  // fold differently in a query and in the longer stored name.
  const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/ς/g, 'σ');
  if (role) {
    const roleNeedle = fold(role);
    rows = rows.filter((r) => fold(r.role).includes(roleNeedle));
  }
  if (company) {
    const needle = fold(company);
    rows = rows.filter((r) => {
      const cell = String(r.company ?? '');
      if (fold(cell).includes(needle)) return true;
      return companiesMatchIgnoringCorporateForm(cell, company);
    });
  }
  if ((company || role) && limit > 0) rows = rows.slice(0, limit);
  if (args.includes('--json')) {
    ctx.log(JSON.stringify(rows, null, 2));
  } else if (args.includes('--csv')) {
    ctx.log(CSV_COLUMNS.map(([name]) => name).join(','));
    for (const r of rows) ctx.log(rowToCsv(r));
  } else {
    ctx.log(HEADER);
    ctx.log(SEPARATOR);
    for (const r of rows) ctx.log(rowToMarkdown(r));
    ctx.error(`\n${rows.length} row(s)`); // stderr so stdout stays pipeable
  }
}

// One tracker number: `--id N`, `--id=N`, or a single bare number. find.mjs and
// set-status.mjs already take the bare form. A second token, or a number next
// to --id, is a usage error so the wrong row is never printed.
function historyId(args, ctx) {
  const positional = [];
  let hasIdFlag = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== 'string' || arg === '') continue;
    if (arg === '--id') {
      hasIdFlag = true;
      // The operand is not a second selector. A missing one falls through to
      // the positive-integer check (the CLI already rejects it).
      if (args[i + 1] !== undefined && !String(args[i + 1]).startsWith('--')) i += 1;
      continue;
    }
    if (arg.startsWith('--id=')) {
      hasIdFlag = true;
      continue;
    }
    if (arg.startsWith('-')) continue;
    positional.push(arg);
  }
  if (hasIdFlag && positional.length > 0) {
    ctx.error(`Error: history takes either --id N or one tracker number, not both (${positional.join(' ')})`);
    throw new TrackerExit(1);
  }
  if (!hasIdFlag && positional.length > 1) {
    ctx.error(`Error: history takes one tracker number, got ${positional.join(' ')}. Example: node tracker.mjs history --id 318`);
    throw new TrackerExit(1);
  }
  const idRaw = hasIdFlag ? flagValue(args, '--id') : positional[0];
  const id = parseApplicationId(idRaw);
  if (id === null) {
    const got = idRaw == null ? '' : ` Got "${idRaw}".`;
    ctx.error(`Error: history requires --id N (a positive integer).${got} Example: node tracker.mjs history 318`);
    throw new TrackerExit(1);
  }
  return id;
}

async function history(args, ctx) {
  const id = historyId(args, ctx);
  const DatabaseSync = await loadSqlite(ctx);
  const db = ctx.openDb(DatabaseSync);
  ensureFresh(db, loadStates(ctx), ctx);
  const app = db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
  if (!app) { ctx.error(`Error: no application with id ${id}`); throw new TrackerExit(1); }
  ctx.log(`#${app.id} ${app.company} — ${app.role}`);
  const events = db.prepare('SELECT status, date, source FROM status_events WHERE app_id = ? ORDER BY id').all(id);
  const width = Math.max(0, ...events.map(e => e.status.length));
  for (const e of events) {
    // A change only a sync saw is named as such: nothing in the ledger backs
    // its date, which is the day of the sync, not the day of the change.
    ctx.log(e.source === EVENT_SOURCES.sync
      ? `  ${e.date}  ${e.status.padEnd(width)}  (no ledger row; observed at sync)`
      : `  ${e.date}  ${e.status}`);
  }
}

// ── Export (index → canonical markdown) ─────────────────────────────
// The inverse of sync: regenerates the table from the index. Used by the
// round-trip tests (md → db → md must be lossless), and as a repaired copy the
// user can review and adopt by hand. It never touches applications.md unless
// explicitly asked to via --out.
//
// "Lossless" means the LAYOUT too, not only the values (#3703). The read side
// maps columns by header name, so a tracker with Location/Via/URL — or a user's
// own column — indexes perfectly; the write side used to emit nine fixed
// columns in a fixed order, so adopting the export cost the user those columns
// with no warning, and `sync` had just said the index matched cleanly. Export
// now rebuilds the header it read and re-materializes unmapped cells from
// `applications.extras` by position, and refuses to write over an existing
// tracker at all when something genuinely cannot be placed.

/** @param {string} raw - the `extras` JSON column. @returns {Object<number,string>} */
function parseExtras(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {}; // a hand-corrupted index cell must not abort the export
  }
}

/**
 * Rebuild the markdown table from indexed rows and the recorded source layout.
 *
 * @param {object[]} rows - `applications` rows, ordered by pos.
 * @param {{header: string, separator: string}} layout - Recorded source layout;
 *   empty header means the source had no header row (legacy positional table).
 * @returns {{header: string, separator: string, body: string[], dropped: string[]}}
 *   `dropped` names every column carrying content this export cannot place —
 *   empty for every layout career-ops can reproduce.
 */
/**
 * The recorded source layout, decoded from `meta` with safe defaults.
 *
 * An index written before these keys existed (or one whose meta was edited by
 * hand) yields the canonical skeleton, which is what the export emitted for
 * every tracker before #3703.
 *
 * @param {Object<string,string>} meta - The `meta` table as a plain object.
 * @returns {{header: string, separator: string, prologue: string[],
 *   epilogue: string[], interior: string[], eol: string}}
 */
function readLayout(meta) {
  const list = (raw, fallback) => {
    try {
      const parsed = JSON.parse(raw ?? '');
      return Array.isArray(parsed) ? parsed.map(String) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    header: meta.md_header || '',
    separator: meta.md_separator || '',
    prologue: list(meta.md_prologue, ['# Applications Tracker', '']),
    epilogue: list(meta.md_epilogue, ['']),
    interior: list(meta.md_interior, []),
    eol: meta.md_eol === '\r\n' ? '\r\n' : '\n',
    secondaryFrom: /^\d+$/.test(meta.md_secondary_from ?? '') ? Number(meta.md_secondary_from) : null,
  };
}

function renderTable(rows, layout) {
  const header = layout.header || HEADER;
  const labels = layout.header ? headerLabels(layout.header) : headerLabels(HEADER);
  const colmap = (layout.header ? detectColumns([layout.header]) : null) || LEGACY_COLMAP;

  // Column index → the indexed field that owns it. Everything else is filled
  // from the row's extras, so a Location/Via/URL/custom column comes back in
  // its own place with its own value.
  const fieldAt = new Map();
  for (const [field, dbField] of Object.entries(SCHEMA_FIELDS)) {
    if (colmap[field] != null) fieldAt.set(colmap[field], dbField);
  }

  const width = labels.length;
  const unplaceable = new Set();
  const sanitized = [];
  const body = rows.map((r) => {
    const extras = parseExtras(r.extras);
    for (const key of Object.keys(extras)) {
      if (Number(key) > width) unplaceable.add(Number(key));
    }
    const cells = [];
    for (let i = 1; i <= width; i++) {
      const field = fieldAt.get(i);
      const value = field ? r[field] : extras[i] ?? '';
      const rendered = cleanCell(value);
      // A cell that had to be rewritten to survive as a table cell — a stray
      // pipe folded into notes comes back as '│'. The VALUE changed, so a
      // silent `--out` would edit the tracker; it belongs in the loss list
      // like any other thing export cannot reproduce (PR #3794 review).
      if (rendered !== String(value ?? '')) {
        sanitized.push(`row #${r.id}, column ${i}${labels[i - 1] ? ` (${labels[i - 1]})` : ''}: "${value}" → "${rendered}"`);
      }
      cells.push(rendered);
    }
    return `| ${cells.join(' | ')} |`;
  });

  const separator = layout.separator
    || (layout.header
      ? `|${labels.map(l => '-'.repeat(Math.max(3, l.length + 2))).join('|')}|`
      : SEPARATOR);

  const dropped = [
    ...[...unplaceable].sort((a, b) => a - b)
      .map(i => `column ${i}${labels[i - 1] ? ` (${labels[i - 1]})` : ''}`),
    ...sanitized,
  ];
  return { header, separator, body, dropped };
}

async function exportMd(args, ctx) {
  const outPath = flagValue(args, '--out');
  const force = args.includes('--force');
  if (outPath && existsSync(outPath) && statSync(outPath).isDirectory()) {
    ctx.error(`Error: --out ${outPath} is a directory — pass a file path.`);
    throw new TrackerExit(1);
  }

  const trackerPath = canonicalizeTrackerPath(ctx.mdPath);
  const writesTracker = outPath
    ? canonicalizeTrackerPath(outPath) === trackerPath
    : false;
  const trackerTransaction = writesTracker
    ? await openTrackerTransaction(trackerPath)
    : null;

  try {
    const DatabaseSync = await loadSqlite(ctx);
    const db = ctx.openDb(DatabaseSync);
    const states = loadStates(ctx);
    ensureFresh(db, states, ctx);
    const rows = db.prepare('SELECT * FROM applications ORDER BY pos').all();
    const meta = db.prepare('SELECT key, value FROM meta').all()
      .reduce((acc, m) => Object.assign(acc, { [m.key]: m.value }), {});
    const layout = readLayout(meta);
    // Rows below a second table's header were indexed against the FIRST
    // table's columns, so rebuilding them here would move archived data into
    // the active table under a header it never had. They are named instead.
    const primary = layout.secondaryFrom == null ? rows : rows.slice(0, layout.secondaryFrom);
    const secondary = layout.secondaryFrom == null ? [] : rows.slice(layout.secondaryFrom);
    const { header, separator, body, dropped } = renderTable(primary, layout);
    // The lines around the table are replayed verbatim; the ones inside it that
    // no single rebuilt table can hold are reported instead, never invented.
    const out = [...layout.prologue, header, separator, ...body, ...layout.epilogue]
      .join(layout.eol);

    const losses = [
      ...dropped,
      ...layout.interior.map(line => `line between table rows: ${line === '' ? '(blank)' : `"${line}"`}`),
      ...secondary.map(r => `row #${r.id} (${r.company} — ${r.role}) belongs to a later table; the rebuilt one has no place for it`),
    ];
    // Never lose anything quietly. Worth reporting even though the rebuild above
    // leaves `losses` empty for every file career-ops itself produces: it is
    // what turns data loss into a decision the user makes.
    if (losses.length) {
      ctx.error(`Warning: ${losses.length} item(s) in ${ctx.mdPath} cannot be reproduced by export and will be dropped:`);
      for (const d of losses) ctx.error(`  ${d}`);
      ctx.error('Cells outside the declared header, and content between the first and last table row, have nowhere to go in a single rebuilt table.');
    }

    if (!outPath) {
      ctx.stdout.write(out);
      return;
    }
    mkdirSync(dirname(outPath) || '.', { recursive: true });
    const writeTarget = writesTracker ? trackerPath : outPath;
    // Overwriting an existing file with a table known to be missing columns is
    // the failure mode of #3703 — the .bak below makes it recoverable, but only
    // for a user who was told there was something to recover.
    if (losses.length && existsSync(writeTarget) && !force) {
      ctx.error(`Refusing to overwrite ${outPath} — that would drop the item(s) listed above.`);
      ctx.error('Re-run with --force if you have read the list and want the export anyway.');
      // A return, never an exit: exiting here would skip the finally below and
      // leave the tracker lock dir held until it goes stale.
      return 1;
    }
    // Never silently clobber — whatever was there is backed up first. Under the
    // export's own suffix for every target: a plain `.bak` on a file named
    // applications.md.pre-delete would land on the delete backup.
    if (existsSync(writeTarget)) {
      const backupPath = backupFileAtomically(writeTarget, '.pre-export.bak');
      ctx.error(`Existing ${outPath} backed up to ${backupPath}`);
    }
    if (trackerTransaction) trackerTransaction.replace(out);
    // As bytes: the old file has its backup, so it is replaced in any encoding.
    else writeFileAtomic(outPath, Buffer.from(out));
    ctx.error(`Exported ${body.length} applications to ${outPath}`);
    // Index the numbers just written, still under the tracker lock. Left to the
    // next sync, a date or company corrected before it would leave a renumbered
    // row matching neither its old number nor its old cells (#9101).
    if (writesTracker) syncIndex(db, states, ctx);
  } finally {
    trackerTransaction?.close();
  }
}

// ── Main ────────────────────────────────────────────────────────────

function trackerRowNums(content) {
  const lines = content.split('\n');
  const colmap = resolveColumns(lines.map(l => l.trim()));
  const nums = new Set();
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const num = rowNumber(t, colmap);
    if (num !== null) nums.add(Number(num));
  }
  return nums;
}

// Follow-ups, contacts, status-log lines, salary observations and
// active-interviews references for a row stay in their files under its number
// after the row is gone. Say so, so the user knows they now belong to no
// application.
async function followupNote(ctx, rawNum, liveNums) {
  const num = String(rawNum).trim();
  const target = Number(num);
  const parts = [];
  // Each file is read on its own: when one cannot be read, the count from the
  // other still reaches the notice and the failure is reported apart.
  const failures = [];
  const path = process.env.CAREER_OPS_FOLLOWUPS || join(dirname(ctx.mdPath), 'follow-ups.md');
  if (existsSync(path)) {
    try {
      const { parseFollowups, parseRedirects, resolveRedirect } = await import('./followup-cadence.mjs');
      const content = readFileSync(path, 'utf-8');
      const redirects = parseRedirects(content);
      const count = parseFollowups(content).filter(f =>
        f.appNum === target || (Number.isInteger(target) && resolveRedirect(f.appNum, redirects, liveNums) === target)
      ).length;
      if (count > 0) parts.push(`${count} follow-up entr${count === 1 ? 'y' : 'ies'} for #${num} in ${path}`);
    } catch (err) {
      failures.push(`follow-ups (${err.message})`);
    }
  }
  const contactsPath = join(dirname(ctx.mdPath), 'contacts.tsv');
  if (existsSync(contactsPath)) {
    try {
      const count = readFileSync(contactsPath, 'utf-8').split('\n')
        .filter(l => l && !l.startsWith('#') && (l.split('\t')[7] ?? '').trim() === String(num)).length;
      if (count > 0) parts.push(`${count} contact${count === 1 ? '' : 's'} for #${num} in ${contactsPath}`);
    } catch (err) {
      failures.push(`contacts (${err.message})`);
    }
  }
  const statusLog = ctx.ledgerPath();
  if (existsSync(statusLog)) {
    try {
      const count = readFileSync(statusLog, 'utf-8').split(/\r?\n/)
        .filter(l => (l.split('\t')[0] ?? '').trim() === num).length;
      if (count > 0) parts.push(`${count} status-log line${count === 1 ? '' : 's'} for #${num} in ${statusLog}`);
    } catch (err) {
      failures.push(`status log (${err.message})`);
    }
  }
  // The workspace dedup-tracker moves these files in. The configured tracker
  // keeps the path it was given, so a symlinked one stays in its workspace.
  const dataRoot = getCareerOpsRoot();
  const workspaceRoot = ctx.mdPath === resolveTrackerPath(dataRoot) ? resolveWorkspaceRootFor(dataRoot) : resolveWorkspaceRoot(ctx.mdPath);
  try {
    const { observationsPath, normalizeId } = await import('./salary-gap.mjs');
    const obsPath = observationsPath(workspaceRoot);
    if (existsSync(obsPath)) {
      const count = readFileSync(obsPath, 'utf-8').split(/\r?\n/)
        .filter(l => l.trim() && !l.trim().startsWith('#') && normalizeId(l.split('\t')[0]) === normalizeId(num)).length;
      if (count > 0) parts.push(`${count} salary observation${count === 1 ? '' : 's'} for #${num} in ${obsPath}`);
    }
  } catch (err) {
    failures.push(`salary observations (${err.message})`);
  }
  try {
    const { interviewsPath, countTrackerRefs } = await import('./tracker-sync-check.mjs');
    const interviews = interviewsPath(workspaceRoot);
    if (existsSync(interviews)) {
      const count = countTrackerRefs(readFileSync(interviews, 'utf-8'), target);
      if (count > 0) parts.push(`${count} active-interviews reference${count === 1 ? '' : 's'} to #${num} in ${interviews}`);
    }
  } catch (err) {
    failures.push(`active interviews (${err.message})`);
  }
  return {
    note: parts.length ? `${parts.join(' and ')} will belong to no application` : '',
    failures,
  };
}

// The note is advice after the row is gone. A failure reading the follow-ups or
// contacts is reported as its own problem and never as a failed delete.
async function reportFollowupNote(ctx, num, liveNums, wrap) {
  let result;
  try {
    result = await followupNote(ctx, num, liveNums);
  } catch (err) {
    ctx.error(`(follow-up notice skipped: ${err.message})`);
    return;
  }
  if (result.note) ctx.error(wrap(result.note));
  if (result.failures.length > 0) ctx.error(`(follow-up notice incomplete: could not read ${result.failures.join(' and ')})`);
}

// Say why removeRowByNum removed nothing and return the exit status: 1 for no
// such number, AMBIGUOUS when the number is on several rows or --expect-row
// does not pick exactly one. Each candidate is printed with the hash that
// selects it, so the next run can name the row to delete.
function reportNoRemoval({ matches, selected }, num, expectRow, ctx) {
  if (matches.length === 0) {
    ctx.error(`No application numbered ${num} in ${ctx.mdPath}.`);
    return CLI_EXIT.USAGE;
  }
  if (expectRow !== null && selected === 0) {
    ctx.error(`No row numbered ${num} in ${ctx.mdPath} matches --expect-row; the row changed since review or the hash is wrong. Nothing was removed.`);
  } else {
    ctx.error(`Application #${num} is on ${matches.length} rows in ${ctx.mdPath}; nothing was removed.`);
    if (expectRow !== null) ctx.error(`${selected} of them match --expect-row (they differ only in Status).`);
  }
  ctx.error('Rows carrying that number:');
  for (const m of matches) {
    ctx.error(m.identity
      ? `  --expect-row ${m.identity}  ${m.date}  ${m.company} — ${m.role}`
      : '  (row too short to parse; fix it in the tracker first)');
  }
  return CLI_EXIT.AMBIGUOUS;
}

// `delete --num N` removes one application row from applications.md and rebuilds
// the derived index. The markdown stays the source of truth: callers (incl. the
// web) orchestrate this script rather than editing applications.md directly.
// The read and atomic replacement share merge-tracker's cross-process lock.
async function deleteApp(args, ctx) {
  const num = flagValue(args, '--num');
  const expectRow = flagValue(args, '--expect-row');
  if (!num) {
    ctx.error('Usage: node tracker.mjs delete --num <N> [--expect-row HASH] [--dry-run]   (remove one application row by its number)');
    throw new TrackerExit(1);
  }
  if (expectRow !== null && !/^[a-f0-9]{64}$/.test(expectRow)) {
    ctx.error('Error: --expect-row expects a lowercase SHA-256 hash (64 hex characters)');
    throw new TrackerExit(1);
  }
  if (!existsSync(ctx.mdPath)) {
    ctx.error(`Error: ${ctx.mdPath} not found — nothing to delete.`);
    throw new TrackerExit(1);
  }
  if (args.includes('--dry-run')) {
    const before = readUserText(ctx.mdPath);
    const preview = removeRowByNum(before, num, { expectRow });
    if (!preview.removed) throw new TrackerExit(reportNoRemoval(preview, num, expectRow, ctx));
    const { report } = preview;
    ctx.error(`Would remove application ${num} from ${ctx.mdPath}.`);
    // The hash that pins this exact row, so a caller that previews and then
    // confirms (the dashboard) deletes the row it showed and no other.
    if (preview.identity) ctx.error(`(row identity: ${preview.identity})`);
    if (report) ctx.error(`(report file would be orphaned: ${report})`);
    // Another row still carries the number: its follow-ups and contacts are not orphaned.
    if (!trackerRowNums(preview.newContent).has(Number(num))) {
      await reportFollowupNote(ctx, num, trackerRowNums(before), (note) => `(${note})`);
    }
    return;
  }

  const trackerTransaction = await openTrackerTransaction(ctx.mdPath);

  let before;
  let removal;
  // Beside the transaction's canonical path, not ctx.mdPath: a tracker reached
  // through a symlink keeps its backup next to the real file.
  const backupPath = `${trackerTransaction.path}.pre-delete.bak`;
  try {
    before = trackerTransaction.read();
    removal = removeRowByNum(before, num, { expectRow });
    // A return, never a throw past the finally: the lock must be released.
    if (!removal.removed) return reportNoRemoval(removal, num, expectRow, ctx);
    // Backup first, from the bytes read inside the lock, like every other
    // tracker writer (and this script's own `export`). A delete takes the
    // row's status, report link and notes with it, and nothing else on disk
    // holds them. If the backup cannot be written this throws and the row is
    // not removed. It takes the tracker's mode: a chmod 600 tracker must not
    // leave a world-readable copy.
    writeFileAtomic(backupPath, before, { mode: statSync(trackerTransaction.path).mode & 0o777 });
    trackerTransaction.replace(removal.newContent);
  } finally {
    trackerTransaction.close();
  }

  const { report } = removal;
  // Rebuild the derived SQLite index from the now-updated markdown.
  try {
    const states = loadStates(ctx);
    const DatabaseSync = await loadSqlite(ctx);
    const db = ctx.openDb(DatabaseSync);
    syncIndex(db, states, ctx);
  } catch (e) {
    // A command that has already said why it stops (no node:sqlite, no
    // states.yml, a db path equal to the tracker) still stops with status 1,
    // as it did when it called process.exit() from in here.
    if (e instanceof TrackerExit) throw e;
    ctx.error(`(row removed; index resync skipped: ${e.message})`);
  }
  ctx.error(`Removed application ${num} from ${ctx.mdPath} and reindexed.`);
  ctx.error(`Tracker as it was before the delete: ${backupPath}`);
  if (report) ctx.error(`Note: report file may now be orphaned — ${report}`);
  if (!trackerRowNums(removal.newContent).has(Number(num))) {
    await reportFollowupNote(ctx, num, trackerRowNums(before), (note) => `Note: ${note}`);
  }
}

const COMMANDS = { sync, query, history, export: exportMd, delete: deleteApp };

// Every flag each subcommand accepts, from the header comment (lines 24-32).
// #4602: unvalidated flags let a mistyped `--dryrun` (missing the hyphen)
// fall through `delete`'s `args.includes('--dry-run')` check unseen, so the
// row was removed for real instead of failing fast. validateFlags() rejects
// an unrecognized flag before the subcommand ever sees args, and also
// answers `--help`/`-h` per subcommand — assessment-log.mjs picks its valid
// flags by subcommand the same way.
const SUBCOMMAND_FLAGS = {
  sync: {
    known: ['--check', '--help', '-h'],
    valueFlags: [],
    usage: 'Usage: node tracker.mjs sync [--check]\n'
      + '  (re)build applications.db from applications.md\n'
      + '  --check: diagnose only, no write; exit 1 if issues found',
  },
  query: {
    known: ['--status', '--company', '--role', '--since', '--min-score', '--id', '--limit', '--json', '--csv', '--help', '-h'],
    valueFlags: ['--status', '--company', '--role', '--since', '--min-score', '--id', '--limit'],
    usage: 'Usage: node tracker.mjs query [--status Applied] [--company acme] [--role designer]\n'
      + '                              [--since 2026-01-01] [--min-score 4] [--id N] [--limit 20] [--json | --csv]\n'
      + '  --csv: one spreadsheet row per application (numeric score, yes/no pdf, report path)',
  },
  history: {
    known: ['--id', '--help', '-h'],
    valueFlags: ['--id'],
    usage: 'Usage: node tracker.mjs history --id N\n'
      + '  a bare number is the same read: node tracker.mjs history N\n'
      + '  status transitions from status-log.tsv, plus changes only a sync saw',
  },
  export: {
    known: ['--out', '--force', '--help', '-h'],
    valueFlags: ['--out'],
    usage: 'Usage: node tracker.mjs export [--out FILE] [--force]\n'
      + '  inverse: applications.db → markdown (stdout by default)\n'
      + '  --force: write even when columns would be dropped',
  },
  delete: {
    known: ['--num', '--expect-row', '--dry-run', '--help', '-h'],
    valueFlags: ['--num', '--expect-row'],
    usage: 'Usage: node tracker.mjs delete --num N [--expect-row HASH] [--dry-run]\n'
      + '  remove one application row from applications.md + reindex\n'
      + '  a number on several rows removes nothing (exit 3) and lists each row\n'
      + '  with the --expect-row hash (trackerRowIdentity) that picks it',
  },
};

const TOP_LEVEL_USAGE = [
  'Usage: node tracker.mjs <sync|query|history|export|delete> [flags]',
  ...Object.values(SUBCOMMAND_FLAGS).map(({ usage }) => usage),
  'node tracker.mjs <command> --help prints one command. More examples: docs/SCRIPTS.md.',
].join('\n\n');

/**
 * Run one tracker.mjs command against the paths given, in-process.
 *
 * The CLI branch below is the only caller that reads the environment; it
 * resolves the tracker and index paths and calls this. Anything else — a test,
 * another script — passes its own, so two calls in one process can target two
 * trackers (#4758; see resolveDbPath for why that was not possible before).
 *
 * @param {string} command - sync | query | history | export | delete.
 * @param {string[]} [args] - The command's flags, as on the command line.
 * @param {object} options
 * @param {string} options.mdPath - The markdown tracker (source of truth).
 * @param {string} [options.dbPath] - Derived index; defaults to the .db beside mdPath.
 * @param {string} [options.ledgerPath] - Transition ledger; defaults to the
 *   status-log.tsv beside mdPath, where set-status.mjs writes it.
 * @param {{write: Function}} [options.stdout=process.stdout] - Command output.
 * @param {{write: Function}} [options.stderr=process.stderr] - Diagnostics.
 * @returns {Promise<number>} The exit status the CLI exits with.
 */
export async function runTracker(command, args = [], options = {}) {
  const { mdPath, stdout = process.stdout, stderr = process.stderr } = options;
  if (!mdPath) throw new TypeError('runTracker: options.mdPath is required');
  const line = (stream) => (...parts) => { stream.write(`${format(...parts)}\n`); };
  const opened = [];
  const ctx = {
    mdPath,
    stdout,
    log: line(stdout),
    error: line(stderr),
    // Every index a command opens is closed when runTracker returns. A CLI
    // could leave that to process exit; an in-process caller cannot, and on
    // Windows an open handle also keeps the file from being deleted.
    openDb(DatabaseSync) {
      const db = openDb(DatabaseSync, ctx.dbPath());
      opened.push(db);
      return db;
    },
    dbPath() {
      const path = resolveDbPath(mdPath, options.dbPath);
      // SQLite must never open the source of truth itself (an explicit
      // CAREER_OPS_TRACKER_DB could point both names at the same file). Checked
      // where the path is used rather than up front, so a command that never
      // opens the index is not refused over it.
      if (resolve(mdPath) === resolve(path)) {
        ctx.error(`Error: DB path must differ from the markdown path (${mdPath}).`);
        throw new TrackerExit(1);
      }
      return path;
    },
    ledgerPath() {
      return options.ledgerPath || resolveLedgerPath(mdPath);
    },
  };
  // A bare top-level `--help`/`-h` is a request for usage, not an unknown
  // command: it prints the same text and succeeds.
  if (command === '--help' || command === '-h') {
    ctx.log(TOP_LEVEL_USAGE);
    return 0;
  }
  const fn = COMMANDS[command];
  if (!fn) {
    ctx.log(TOP_LEVEL_USAGE);
    return command ? 1 : 0;
  }
  try {
    return (await fn(args, ctx)) ?? 0;
  } catch (err) {
    if (err instanceof TrackerExit) return err.exitCode;
    throw err;
  } finally {
    for (const db of opened) db.close();
  }
}

if (isMainModule(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  // #4602: flags are validated here, at the CLI boundary, before runTracker
  // sees them. validateFlags() prints and calls process.exit(), which is right
  // for a command line and wrong inside runTracker, whose contract is to
  // return the exit status and write only to the streams it was given.
  if (Object.hasOwn(SUBCOMMAND_FLAGS, command)) {
    const { known, valueFlags, usage } = SUBCOMMAND_FLAGS[command];
    // requireOperand refuses `--company=` and a swallowed flag, but not an
    // empty string after the flag (a shell variable that expanded to
    // nothing). Read as absent, `query --company ""` dropped the filter and
    // printed every row, and `export --out ""` wrote to stdout instead of a
    // file, both at exit 0. The numeric flags (--id, --limit, --min-score,
    // --num) already refuse an empty value with their own message. Checked
    // before validateFlags, which exits 0 on --help, so `--company "" --help`
    // fails as `--company= --help` does.
    const empty = ['--status', '--company', '--role', '--since', '--out']
      .find(flag => valueFlags.includes(flag) && flagValue(args, flag)?.trim() === '');
    if (empty) {
      console.error(`Error: ${empty} requires a value`);
      process.exit(1);
    }
    // requireOperand: `query --company --json` must be a usage error, not an
    // unfiltered listing — no subcommand has a richer check of its own.
    validateFlags(args, known, usage, { valueFlags, requireOperand: true });
  }
  runTracker(command, args, {
    mdPath: resolveTrackerPath(getCareerOpsRoot()),
    dbPath: process.env.CAREER_OPS_TRACKER_DB,
  }).then(
    (code) => { process.exitCode = code; },
    (err) => {
      console.error('Fatal:', err.message);
      process.exitCode = 1;
    },
  );
}
