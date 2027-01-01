#!/usr/bin/env node
/**
 * dedup-tracker.mjs — Remove duplicate entries from applications.md
 *
 * Groups by normalized company, then merges only rows whose full role title
 * matches exactly (case- and whitespace-normalized) and whose posting URLs, when
 * both rows carry one, do not conflict. Keeps entry with highest
 * score. If discarded entry had more advanced status, preserves that status,
 * and runs the same status hooks set-status.mjs runs (lib/status-hooks.mjs).
 * Merges notes.
 *
 * Run: node career-ops/dedup-tracker.mjs [--dry-run]
 */

import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  statSync,
  openSync,
  readSync,
  unlinkSync,
} from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { getCareerOpsRoot, rawTrackerPath, resolveTrackerPath } from './path-resolver.mjs';
import { normalizeUrl } from './url-key.mjs';
import {
  openTrackerTransaction, rebuildRow, loadCanonicalStates, resolveCanonicalStateId, resolveCanonicalState,
  stripStatusDecoration, appendLedgerRows, statusLogPath, readUserText, writeFileAtomic, backupFileAtomically,
  resolveWorkspaceRoot, statusDateInCell, prependNote, hasNoteEntry,
} from './tracker-utils.mjs';
import {
  resolveColumns, parseTrackerRow, splitTrackerRow, EXTRA_CELL_NOTICE, isUnsetUrlCell, markedNotesReportLinks,
  splitNoteSegments, parseScore,
} from './tracker-parse.mjs';
import { createTrackerIdentity, reportNumOf } from './lib/tracker-identity.mjs';
import { validateFlags } from './lib/cli-flags.mjs';

const CAREER_OPS = getCareerOpsRoot();
// Support both layouts: data/applications.md (boilerplate) and applications.md
// (original). CAREER_OPS_TRACKER lets tests point the script at an isolated
// fixture so the real user tracker is never touched.
const RAW_APPS_FILE = rawTrackerPath(CAREER_OPS);
const APPS_FILE = resolveTrackerPath(CAREER_OPS);
// Report links resolve against the same root merge-tracker.mjs uses, so the
// two tools read the same report for the same cell.
const REPORTS_ROOT = resolveWorkspaceRoot(APPS_FILE);

// ── CLI args ────────────────────────────────────────────────────────
// Same shape as scan-ats-full.mjs (#1633/PR #1635) and reply-watch.mjs
// (#2743): an unrecognized flag must fail fast, never silently fall through
// to the live-run default and write to the real tracker (#2744). Shared via
// lib/cli-flags.mjs's validateFlags() (#2775).
const KNOWN_FLAGS = ['--dry-run', '--help', '-h'];
const USAGE = `Usage: node dedup-tracker.mjs [--dry-run]`;

const cliArgs = process.argv.slice(2);

const unexpectedPositionals = cliArgs.filter((a) => typeof a === 'string' && !a.startsWith('-'));
if (unexpectedPositionals.length > 0) {
  console.error(`Error: unexpected argument(s): ${unexpectedPositionals.join(', ')}. ${USAGE}`);
  process.exit(1);
}

validateFlags(cliArgs, KNOWN_FLAGS, USAGE);
const DRY_RUN = cliArgs.includes('--dry-run');

const MAX_TRACKER_BYTES = 32 * 1024 * 1024;
const MAX_PENDING_BYTES = 16 * 1024 * 1024;

function lstatOrNull(filePath) {
  try {
    return lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function statOrNull(filePath) {
  try {
    return statSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

// `followLink` is for the tracker: `main` supports data/applications.md linked
// to a private repo, so a linked tracker is read through. Every other file this
// script touches keeps the no-follow guard.
function readRegularFileUtf8Bounded(filePath, maxBytes, label = 'file', { followLink = false } = {}) {
  const lst = followLink ? statOrNull(filePath) : lstatOrNull(filePath);
  if (!lst) {
    throw new Error(`${label} not found: ${filePath}`);
  }
  if (!followLink && lst.isSymbolicLink()) {
    throw new Error(`Refusing symlink for ${label}: ${filePath}`);
  }
  if (!lst.isFile()) {
    throw new Error(`Refusing non-regular ${label}: ${filePath}`);
  }
  const flags = followLink ? fsConstants.O_RDONLY : fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = openSync(filePath, flags);
  } catch (err) {
    if (err?.code === 'ELOOP') {
      throw new Error(`Refusing symlink for ${label}: ${filePath}`);
    }
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing non-regular ${label}: ${filePath}`);
    }
    if (st.size > maxBytes) {
      throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes: ${filePath}`);
    }
    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes: ${filePath}`);
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return readUserText(filePath, Buffer.concat(chunks, total));
  } finally {
    closeSync(fd);
  }
}

// Status advancement order (higher = more advanced in pipeline), keyed by
// states.yml id. Only the ORDER lives here. Every spelling of a state (label,
// alias, localized form) resolves to its id through states.yml, so a new alias
// needs no change in this file.
// Applied > Rejected because an active application outranks a terminal state.
const STATUS_RANK = {
  'skip': 0,
  'discarded': 0,
  // Evaluated must not outrank Rejected. A higher score used to promote a
  // rejection to Evaluated, or delete the rejected row, on a title match.
  'rejected': 2,
  'timeout': 2,
  'offline': 2,
  'evaluated': 2,
  // A pitch that went out outranks a report that is still only evaluated, so a
  // later evaluation of the same role cannot demote it. Below Applied: nothing
  // has been submitted yet.
  'speculative': 2.5,
  'applied': 3,
  'responded': 4,
  'assessment': 5,
  'interview': 6,
  'offer': 7,
  // Hired outranks everything: the accepted-job record must never lose a
  // dedup contest to a repost row.
  'hired': 8,
};

// templates/states.yml is system layer: it lives beside this script, not in the
// data root. It is the only place a status spelling is defined, so without it
// no row can be ranked, and a row ranked 0 is one this script may delete. Stop
// before touching the tracker rather than rank from a partial vocabulary.
//
// A file that parses but does not define one of the ranked states is the same
// hazard, only narrower: every spelling of that state resolves to nothing and
// ranks 0. `states: []` is the limiting case, where that is every row.
const STATES_FILE = join(dirname(fileURLToPath(import.meta.url)), 'templates', 'states.yml');
let CANONICAL_STATES;
try {
  CANONICAL_STATES = loadCanonicalStates(STATES_FILE);
  const defined = new Set(CANONICAL_STATES.map((s) => s.id.toLowerCase()));
  const undefinedIds = Object.keys(STATUS_RANK).filter((id) => !defined.has(id));
  if (undefinedIds.length > 0) throw new Error(`it defines no state with id ${undefinedIds.join(', ')}`);
} catch (err) {
  console.error(`Cannot rank statuses from ${STATES_FILE}: ${err.message}`);
  console.error('dedup-tracker ranks every status through that file and will not guess without it. Nothing was changed.');
  process.exit(1);
}

// Ensure the target tracker directory exists in both normal and fixture mode.
mkdirSync(dirname(APPS_FILE), { recursive: true });

/**
 * Convert a tracker status into its pipeline-advancement rank.
 *
 * Higher ranks represent states that carry more user intent and should not be
 * casually overwritten or removed. Unknown statuses rank as 0 so malformed data
 * is treated conservatively rather than promoted.
 *
 * The cell is resolved through states.yml (resolveCanonicalStateId), which also
 * strips the bold wrappers and trailing dates legacy trackers carry. An alias
 * ("Sent", "Aplicada", "Başvuruldu", "Mülakat"...) therefore ranks as the state
 * the dashboard and set-status.mjs read it as. Ranking one 0 made an Applied
 * row look like a throwaway and let a higher-scored Evaluated sibling delete it.
 *
 * @param {string} status - Raw status cell from applications.md.
 * @returns {number} Numeric rank from STATUS_RANK, or 0 for unknown statuses.
 */
function statusRank(status) {
  const id = resolveCanonicalStateId(status, CANONICAL_STATES);
  return id !== null && Object.hasOwn(STATUS_RANK, id) ? STATUS_RANK[id] : 0;
}

/** A row's cells by column, or null when it has a cell too many and can't be merged safely. */
function rowCells(row) {
  return splitTrackerRow(row.raw, COLMAP, null);
}

/**
 * Check whether a status represents a real application already in motion.
 *
 * Rows at Applied or later have user-visible history that dedup must preserve
 * unless the duplicate relationship is exact. This guard prevents fuzzy title
 * matches from silently deleting an active application record.
 *
 * @param {string} status - Raw status value from the tracker row.
 * @returns {boolean} True when the row is Applied, Responded, Assessment, Interview, or Offer.
 */
function isAdvancedStatus(status) {
  return statusRank(status) >= STATUS_RANK.applied;
}

/**
 * A rejection is kept beside an exact-title sibling unless both rows are the
 * same report. Title match alone is not identity, and Evaluated is not a
 * later status than Rejected.
 *
 * @param {string} status
 * @returns {boolean}
 */
function isRejectedStatus(status) {
  const id = resolveCanonicalStateId(status, CANONICAL_STATES);
  return id === 'rejected' || id === 'timeout' || id === 'offline';
}

// The last Report: marker wins on read. Keep every link from the removed
// row as history without letting it override the keeper's report (#9206).
function asReportHistory(note, seenReports) {
  let cursor = 0;
  let prose = '';
  const history = [];
  for (const { start, end, link, reportNumber } of markedNotesReportLinks(note)) {
    if (reportNumber == null) continue;
    prose += note.slice(cursor, start);
    if (!seenReports.has(link)) history.push(`also evaluated in ${link}`);
    seenReports.add(link);
    cursor = end;
  }
  return [(prose + note.slice(cursor)).trim(), ...history];
}

/**
 * Build a stable key for logging one protected same-title pair only once.
 *
 * The nested dedup loop can encounter a protected pair during cluster building.
 * Sorting the row numbers produces the same key regardless of comparison order,
 * which keeps the warning output readable and avoids repeated noise.
 *
 * @param {object} a - First parsed applications.md row.
 * @param {object} b - Second parsed applications.md row.
 * @returns {string} Stable pair key in ascending tracker-number order.
 */
function pairKey(a, b) {
  return [a.num, b.num].sort((x, y) => x - y).join(':');
}

const protectedTitlePairs = new Set();

// Row identity lives in lib/tracker-identity.mjs, shared with merge-tracker.mjs
// and verify-pipeline.mjs. `ids` is the run's comparer, built once the column
// map is known.
let ids;
let pairsCompared = 0;

/**
 * Decide whether two same-company tracker rows should be deduplicated.
 *
 * ids.sameOpening() says whether the rows are one opening: the same report, an
 * exact title, or neither (lib/tracker-identity.mjs has the rule, including the
 * URL and requisition-id vetoes).
 *
 * The status guard is this tool's own: when only the title matches and either
 * row is already Applied or later, or Rejected, dedup keeps both and warns.
 * Deleting an in-flight application would lose its status, report link, and
 * notes unless the rows are the same report.
 *
 * @param {object} a - First parsed applications.md row.
 * @param {object} b - Second parsed applications.md row.
 * @returns {boolean} True when dedup may cluster the two rows as duplicates.
 */
function roleMatch(a, b) {
  const same = ids.sameOpening(a, b);
  if (same !== 'title') return same === 'report';

  // Exact-title duplicates that have entered the real application pipeline are
  // kept separate. A user may already have applied to one row; deleting it
  // because a higher-scored exact-title sibling exists would lose status,
  // report, and notes. Keep both unless the rows are the same report through
  // the same channel.
  if (isAdvancedStatus(a.status) || isAdvancedStatus(b.status) || isRejectedStatus(a.status) || isRejectedStatus(b.status)) {
    const key = pairKey(a, b);
    if (!protectedTitlePairs.has(key)) {
      protectedTitlePairs.add(key);
      const why = isRejectedStatus(a.status) || isRejectedStatus(b.status)
        ? 'a rejection is kept unless the report and channel are the same'
        : 'advanced status requires the same report through the same channel';
      console.warn(`⚠️  Keep #${a.num} and #${b.num}: exact-title match but ${why}`);
    }
    return false;
  }

  return true;
}

/**
 * Parse one Markdown table row from applications.md into a tracker object.
 *
 * Header and separator rows return null because they either lack enough cells
 * or do not have a numeric tracker id. Valid data rows keep the raw line; the
 * caller attaches the physical line index after parsing so later updates and
 * removals never depend on tracker numbers being globally unique.
 *
 * @param {string} line - One line from applications.md.
 * @returns {object|null} Parsed tracker row, or null for non-application lines.
 */
function parseAppLine(line) {
  return parseTrackerRow(line, COLMAP);
}

// Read
// A linked tracker is followed on read: `main` supports data/applications.md
// pointing at a private repo, including through CAREER_OPS_TRACKER. Only a
// tracker that is not a regular file at all is refused.
const defaultDataTracker = join(CAREER_OPS, 'data', 'applications.md');
const dataTrackerStat = !process.env.CAREER_OPS_TRACKER?.trim() ? statOrNull(defaultDataTracker) : null;
if (dataTrackerStat && !dataTrackerStat.isFile()) {
  console.error(`Refusing unsafe tracker target (non-regular file): ${defaultDataTracker}`);
  process.exit(1);
}
const rawAppsStat = statOrNull(RAW_APPS_FILE);
if (rawAppsStat && !rawAppsStat.isFile()) {
  console.error(`Refusing unsafe tracker target (non-regular file): ${RAW_APPS_FILE}`);
  process.exit(1);
}
const appsStat = statOrNull(APPS_FILE);
if (!rawAppsStat && !appsStat) {
  console.log('No applications.md found. Nothing to dedup.');
  process.exit(0);
}
if (appsStat && !appsStat.isFile()) {
  console.error(`Refusing unsafe tracker target (non-regular file): ${APPS_FILE}`);
  process.exit(1);
}

let trackerTransaction = null;
let statusHooks = null;
let localToday = null;
let committed = false;
const releaseClaims = [];
// Kept rows that take over a removed duplicate's more advanced status. Each is
// a real status change for that row number, so it gets the status hooks once
// the write has landed.
const promotions = [];
// Removed row number -> the row that kept its place, for the follow-up log.
const removedInto = [];
let preLiveNums = new Set();
let liveNums = new Set();
const pendingPath = join(dirname(APPS_FILE), '.dedup-pending-moves.json');
// The kinds of move a failed run leaves for the next one, in the order they run.
const PENDING_KINDS = ['contacts', 'followups', 'salary', 'interviews'];
let pending = Object.fromEntries(PENDING_KINDS.map(k => [k, []]));
let pendingValid = true;
let COLMAP;
if (!DRY_RUN) {
  try {
    trackerTransaction = await openTrackerTransaction(APPS_FILE);
    trackerTransaction.read = () =>
      readRegularFileUtf8Bounded(trackerTransaction.path, MAX_TRACKER_BYTES, 'tracker file', { followLink: true });
  } catch (err) {
    console.error(`Cannot acquire tracker lock: ${err.message}`);
    process.exit(1);
  }
  process.once('exit', () => {
    try { trackerTransaction.close(); } catch {}
  });
}
try {
const rawAppCheck = statOrNull(RAW_APPS_FILE);
if (rawAppCheck && !rawAppCheck.isFile()) {
  throw new Error(`Refusing unsafe tracker target (non-regular file): ${RAW_APPS_FILE}`);
}
const content = trackerTransaction
  ? trackerTransaction.read()
  : readRegularFileUtf8Bounded(APPS_FILE, MAX_TRACKER_BYTES, 'tracker file', { followLink: true });
const lines = content.split('\n');
// Only the header can use a legacy layout. This writer still rebuilds pipe rows.
COLMAP = resolveColumns(lines, { allowLegacyHeader: true });

// Parse all entries
const entries = [];

for (let i = 0; i < lines.length; i++) {
  if (!lines[i].startsWith('|')) continue;
  const app = parseAppLine(lines[i]);
  if (app && app.num > 0) {
    app.lineIdx = i;
    entries.push(app);
  }
}

console.log(`📊 ${entries.length} entries loaded`);

// This tool deletes rows, so it compares at role tolerance `exact` and reads
// any two different posting URLs as two openings. The snapshot builds each
// row's company and posting keys once.
ids = createTrackerIdentity({ reportsRoot: REPORTS_ROOT }).snapshot({ viaColumn: COLMAP.via != null });

// Group rows into the buckets that get compared pairwise: a blind row (`?`,
// #1596) by its Via channel, a named row by its company stem. ids.bucketKey()
// has the rule. Each row's company key is built here, once.
const groups = new Map();
for (const entry of entries) {
  const key = ids.bucketKey(entry);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(entry);
}

// Find duplicates
let removed = 0;
const linesToRemove = new Set();

for (const companyEntries of groups.values()) {
  if (companyEntries.length < 2) continue;

  // Within same company, find role matches
  const processed = new Set();
  for (let i = 0; i < companyEntries.length; i++) {
    if (processed.has(i)) continue;
    const cluster = [companyEntries[i]];
    processed.add(i);

    for (let j = i + 1; j < companyEntries.length; j++) {
      if (processed.has(j)) continue;
      pairsCompared++;
      // Rows share a bucket, not an employer or an opening. The candidate must
      // match EVERY cluster member, not just the seed, because neither test is
      // transitive. A bare "Acme" matches both "Acme Solutions" and "Acme
      // Technologies", which never match each other, and two blind rows each
      // inside the re-post window of a third can sit outside each other's. A
      // seed with no URL would admit two rows naming different postings, and a
      // Rejected row that joined on shared report identity would let a later
      // exact-title row in through the seed alone and delete the rejection.
      const candidate = companyEntries[j];
      if (cluster.every(member => ids.sameEmployer(member, candidate))
          && cluster.every(member => roleMatch(member, candidate))) {
        cluster.push(companyEntries[j]);
        processed.add(j);
      }
    }

    // Merging rewrites the kept row and deletes the others. A row with a cell too
    // many stays out of it when that could drop text, which no column would carry
    // over, when its Status may be another cell, or when it may have a job link that
    // is read as part of the note.
    if (cluster.length > 1) {
      for (const row of cluster.filter(r => !rowCells(r))) {
        console.warn(`⚠️  Not merging #${row.num}: it ${EXTRA_CELL_NOTICE}`);
        cluster.splice(cluster.indexOf(row), 1);
      }
    }
    if (cluster.length < 2) continue;

    // Keep the one with highest score
    cluster.sort((a, b) => parseScore(b.score) - parseScore(a.score));
    const keeper = cluster[0];

    const parts = rowCells(keeper).map(s => s.trim());

    // A second report belongs in Notes. Without that column, keep the group
    // intact before promoting status or redirecting the removed rows' history.
    if (COLMAP.notes == null) {
      const donor = cluster.find(row => row.report !== keeper.report && !isUnsetUrlCell(row.report));
      if (donor) {
        console.warn(`⚠️  Skipping merge into #${keeper.num}: no Notes column to preserve the report from #${donor.num}.`);
        continue;
      }
    }

    // Check if any removed entry has more advanced status
    let bestStatusRank = statusRank(keeper.status);
    let bestStatus = keeper.status;
    for (let k = 1; k < cluster.length; k++) {
      const rank = statusRank(cluster[k].status);
      // Rejected/Timeout/Offline outrank pre-response states (Evaluated,
      // Speculative, Applied — all ranks < responded) on a same-report merge
      // regardless of row order. Responded and later stages still advance.
      const candidateId = resolveCanonicalStateId(cluster[k].status, CANONICAL_STATES);
      const bestId = resolveCanonicalStateId(bestStatus, CANONICAL_STATES);
      const candidateIsTerminal = isRejectedStatus(cluster[k].status);
      const bestIsTerminal = isRejectedStatus(bestStatus);
      const isTimeoutOrOffline = (id) => id === 'timeout' || id === 'offline';
      const rejectionWins = rank === bestStatusRank && candidateIsTerminal && !bestIsTerminal;
      const terminalBeatsPreResponse = isTimeoutOrOffline(candidateId) && bestStatusRank < STATUS_RANK.responded && !bestIsTerminal;
      const preResponseBlockedByTerminal = isTimeoutOrOffline(bestId) && rank < STATUS_RANK.responded && !candidateIsTerminal;
      if ((rank > bestStatusRank && !preResponseBlockedByTerminal) || rejectionWins || terminalBeatsPreResponse) {
        bestStatusRank = rank;
        bestStatus = cluster[k].status;
      }
    }

    // A dated Status cell (`Applied 2026-09-03`) this merge would drop: every
    // removed row's, and the keeper's own when a promotion replaces it. Its date
    // is often the only record of when the row reached that state, so the whole
    // cell moves to the keeper's Notes below, as normalize-statuses does.
    // A removed cell identical to the one the keeper keeps loses nothing.
    const keptCell = bestStatus === keeper.status ? String(keeper.status ?? '').trim() : null;
    const datedCells = [];
    for (const row of cluster) {
      const cell = String(row.status ?? '').trim();
      if (cell === keptCell) continue;
      if (statusDateInCell(cell) && !datedCells.includes(cell)) datedCells.push(cell);
    }
    if (datedCells.length && COLMAP.notes == null) {
      console.warn(`⚠️  Skipping merge into #${keeper.num}: no Notes column to keep the status date in "${datedCells[0]}".`);
      continue;
    }

    // Update keeper's status if a removed entry had a more advanced one
    if (bestStatus !== keeper.status) {
      const lineIdx = keeper.lineIdx;
      if (lineIdx !== undefined) {
        // The donor's spelling, without its bold or trailing date. statusRank()
        // strips both before ranking, so a legacy `Applied 2026-01-02` cell can
        // win. Copied verbatim it put a date in the keeper's Status cell, and
        // resolveCanonicalState() then read the promoted status as unknown: the
        // ledger recorded `to: -`, which funnel-velocity replays as retracting
        // the row's last real transition, and the Applied/Interview hooks below
        // never ran.
        const promoted = stripStatusDecoration(bestStatus);
        parts[COLMAP.status] = promoted;
        lines[lineIdx] = rebuildRow(parts) + (lines[lineIdx].endsWith('\r') ? '\r' : '');
        const donorNum = cluster.find(e => e.status === bestStatus)?.num;
        console.log(`  📝 #${keeper.num}: status promoted to "${promoted}" (from #${donorNum})`);
        promotions.push({ keeper, from: keeper.status, to: promoted, donorNum });
      }
    }

    // Merge notes from removed entries. Compare whole `; `-separated entries,
    // not substrings: a removed note "contact: ana" is not already present just
    // because the keeper says "contact: anastasia".
    const hasNoteSegment = (notes, segment) =>
      splitNoteSegments(notes).some((part) => part.trim() === segment);
    let mergedNotes = String(keeper.notes || '').trim();
    const originalNotes = mergedNotes;
    // A Report column that names a report is the keeper's active report, and
    // markers in Notes are history only. When the column exists but the cell
    // is empty (`—`), the keeper's active report is the marked Notes link —
    // the same fallback merge-tracker reads — so the removed row's link has
    // to become history there too (#9720).
    const keeperReportInColumn = COLMAP.report != null && !isUnsetUrlCell(keeper.report);
    const reports = keeperReportInColumn ? [] : markedNotesReportLinks(mergedNotes);
    const seenReports = new Set(reports.filter(field => field.reportNumber != null).map(field => field.link));
    const lastLink = reports.at(-1)?.link;
    for (let k = 1; k < cluster.length; k++) {
      const dupReport = String(cluster[k].report || '').trim();
      if (reportNumOf(dupReport) !== null && !ids.sameReport(cluster[k], keeper)) {
        const reportNote = `also evaluated in ${dupReport}`;
        if (!hasNoteSegment(mergedNotes, reportNote)) {
          // A bare final `Report: [1](…)` marker is accepted only while it
          // ends the cell; text appended after it has to be preceded by the
          // period the reader requires. A marker that already has its period
          // is left as written.
          if (reports.at(-1)?.end === mergedNotes.length && !mergedNotes.endsWith('.')) mergedNotes += '.';
          mergedNotes = mergedNotes && mergedNotes !== 'N/A' && mergedNotes !== '-' ? `${mergedNotes}; ${reportNote}` : reportNote;
        }
      }
      const dupNotes = String(cluster[k].notes || '').trim();
      if (dupNotes && dupNotes !== 'N/A' && dupNotes !== '❌' && dupNotes !== 'pending' && dupNotes !== '-') {
        // The removed row's notes may hold several `; `-separated entries, so
        // compare each one: when both rows say "a; b", neither entry is missing
        // and nothing is appended.
        let additions = splitNoteSegments(dupNotes)
          .map((part) => part.trim())
          .filter(Boolean)
          .filter((segment) => !hasNoteSegment(mergedNotes, segment));
        if (seenReports.size) {
          additions = additions.flatMap(note => asReportHistory(note, seenReports))
            .filter(note => note && !hasNoteSegment(mergedNotes, note));
          // Even an unrelated "Expense report: [receipt](...)." matches
          // the reader. Preserve that prose before the active report.
          if (additions.some(note => markedNotesReportLinks(note).length)) {
            mergedNotes = `${additions.join('; ')}; ${mergedNotes}`;
            continue;
          }
        }
        if (additions.length > 0) {
          // A bare final link needs its terminator once it is no longer last.
          if (lastLink && mergedNotes.endsWith(lastLink)) mergedNotes += '.';
          mergedNotes = mergedNotes && mergedNotes !== 'N/A' && mergedNotes !== '-'
            ? `${mergedNotes}; ${additions.join('; ')}`
            : additions.join('; ');
        }
      }
    }

    // The moved cells go first, unless Notes already holds an apply date:
    // parseAppliedDate() takes the first one, and a date the user wrote in
    // Notes outranks one copied from a Status cell. They stay in the cluster's
    // score order as one block: prepending them one at a time reversed it, and
    // a moved `Applied` cell then sent the cells after it to the end. Loaded
    // only when a dated cell moves, like the status hooks below.
    const moved = datedCells.filter(cell => !hasNoteEntry(mergedNotes, cell));
    if (moved.length) {
      const { parseAppliedDate } = await import('./followup-cadence.mjs');
      if (parseAppliedDate(mergedNotes)) {
        // A bare final link needs its terminator once it is no longer last.
        if (lastLink && mergedNotes.endsWith(lastLink)) mergedNotes += '.';
        mergedNotes = `${mergedNotes}; ${moved.join('; ')}`;
      } else {
        mergedNotes = prependNote(mergedNotes, moved.join('; '));
      }
    }

    if (mergedNotes !== originalNotes) {
      const lineIdx = keeper.lineIdx;
      if (lineIdx !== undefined) {
        parts[COLMAP.notes] = mergedNotes;
        lines[lineIdx] = rebuildRow(parts) + (lines[lineIdx].endsWith('\r') ? '\r' : '');
        keeper.notes = mergedNotes;
        console.log(`  📝 #${keeper.num}: notes merged`);
      }
    }

    // Carry over a posting URL the keeper lacks. The URL cell is the
    // deterministic dedup key (#3516): left on a deleted row it went with it,
    // and the surviving row, often the Applied one whose status was just
    // promoted onto it, fell back to fuzzy company+role matching from then on.
    // Cluster members never name two different postings (sameOpening() vetoes
    // that), so the first URL found is this posting's. The donor's raw cell is
    // copied, so a `[label](href)` link stays a link.
    if (COLMAP.url != null && !normalizeUrl(keeper.url) && keeper.lineIdx !== undefined) {
      const donor = cluster.slice(1).find(e => e.lineIdx !== undefined && normalizeUrl(e.url));
      if (donor) {
        parts[COLMAP.url] = rowCells(donor)[COLMAP.url].trim();
        lines[keeper.lineIdx] = rebuildRow(parts) + (lines[keeper.lineIdx].endsWith('\r') ? '\r' : '');
        keeper.url = donor.url;
        console.log(`  🔗 #${keeper.num}: posting URL kept from #${donor.num}`);
      }
    }

    // Remove duplicates
    for (let k = 1; k < cluster.length; k++) {
      const dup = cluster[k];
      const lineIdx = dup.lineIdx;
      if (lineIdx !== undefined) {
        linesToRemove.add(lineIdx);
        removedInto.push({ from: dup.num, to: keeper.num });
        removed++;
        console.log(`🗑️  Remove #${dup.num} (${dup.company} — ${dup.role}, ${dup.score}) → kept #${keeper.num} (${keeper.score})`);
      }
    }
  }
}

// Remove lines (in reverse order to preserve indices)
const sortedRemoveIndices = [...linesToRemove].sort((a, b) => b - a);
for (const idx of sortedRemoveIndices) {
  lines.splice(idx, 1);
}

console.log(`\n📊 ${removed} duplicates removed`);

if (!DRY_RUN) {
  // Validate pending moves BEFORE committing tracker removals so an unreadable,
  // symlinked, non-object, or oversized file never loses prior pending moves.
  try {
    if (lstatOrNull(pendingPath)) {
      const saved = JSON.parse(readRegularFileUtf8Bounded(pendingPath, MAX_PENDING_BYTES, 'pending moves file'));
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        throw new Error('pending moves JSON must be an object');
      }
      const clean = (list) => (Array.isArray(list) ? list : [])
        .filter(m => m && Number.isInteger(m.from) && Number.isInteger(m.to));
      pending = Object.fromEntries(PENDING_KINDS.map(k => [k, clean(saved[k])]));
    }
  } catch (err) {
    pendingValid = false;
    console.error(`⚠ pending moves could not be read (${pendingPath}): ${err.message}`);
    process.exitCode = 1;
  }
}

if (!DRY_RUN && pendingValid && removed > 0) {
  const backupPath = `${APPS_FILE}.pre-dedup.bak`;
  const bakStat = lstatOrNull(backupPath);
  if (bakStat && (bakStat.isSymbolicLink() || !bakStat.isFile())) {
    console.error(`Refusing unsafe backup target (symlink or non-regular file): ${backupPath}`);
    process.exitCode = 1;
    throw new Error(`Refusing unsafe backup target: ${backupPath}`);
  }
  backupFileAtomically(APPS_FILE, '.pre-dedup.bak');
  // Loaded only when a status moves, so a run that just drops duplicates keeps
  // the import closure it always had.
  if (promotions.length > 0) {
    statusHooks = await import('./lib/status-hooks.mjs');
    ({ localToday } = await import('./lib/local-today.mjs'));
    for (const p of promotions) releaseClaims.push(statusHooks.claimStatusActivity(p.keeper, `dedup-tracker → ${p.to}`));
  }
  // The removed rows' history goes to the row that kept their place: copies of
  // their ledger lines under the kept number, read inside the lock and written
  // in the same append as the promotions. A number another row still carries
  // keeps its lines.
  const ledgerPath = statusLogPath(APPS_FILE);
  const stillLive = new Set(entries.filter(e => !linesToRemove.has(e.lineIdx)).map(e => e.num));
  const historyMoves = statOrNull(ledgerPath) ? removedInto.filter(m => !stillLive.has(m.from)) : [];
  const movedLedgerLines = historyMoves.length > 0 ? (await import('./funnel-velocity.mjs')).movedLedgerLines : null;
  trackerTransaction.replace(lines.join('\n'));
  // Inside the lock window, like set-status's own append. The removed row's
  // lines stay as written and their copies come first; the promotion line says
  // where the kept row's status came from. dedup-tracker did not observe the transition, it found
  // it, so funnel-velocity counts the row but keeps it out of day-math: dated
  // today, it would otherwise read as "applied today".
  // The keeper's own cell can be a dated legacy one too; strip it the same way
  // so a known prior state is not logged as unknown.
  //
  // A status the ledger does not hold cannot be undone, so a failed append puts
  // the tracker back and the run fails, as set-status.mjs does since #7143.
  // The copies and every promotion go in one append: appendLedgerRows()
  // returns the ledger to the size it had before, so no line survives for a
  // merge that was put back.
  const ledgerState = status => resolveCanonicalState(stripStatusDecoration(status), CANONICAL_STATES) ?? '-';
  let logged = true;
  let movedHistory = '';
  if (promotions.length > 0 || historyMoves.length > 0) {
    const date = promotions.length > 0 ? localToday() : null;
    const promoted = promotions
      .map(p => `${p.keeper.num}\t${date}\t${ledgerState(p.from)}\t${ledgerState(p.to)}\tdedup-tracker\tfrom #${p.donorNum}\n`)
      .join('');
    try {
      if (movedLedgerLines) movedHistory = movedLedgerLines(readRegularFileUtf8Bounded(ledgerPath, MAX_TRACKER_BYTES, 'status log', { followLink: true }), historyMoves, CANONICAL_STATES);
      if (movedHistory || promoted) appendLedgerRows(ledgerPath, movedHistory + promoted);
    } catch (err) {
      logged = false;
      let restored = false;
      try {
        trackerTransaction.replace(content);
        restored = true;
      } catch { /* reported below */ }
      console.error(restored
        ? `❌ Could not write the status log (${err.message}), so the tracker was put back: no duplicate was removed.`
        : `❌ Could not write the status log (${err.message}), and could not put the tracker back: ${removed} duplicate(s) are gone, ${promotions.length} promoted status(es) have no status-log line and the removed rows' history was not copied to the kept rows. The original is in ${backupPath}.`);
      process.exitCode = 1;
    }
  }
  if (logged) {
    if (movedHistory) console.log(`📜 ${movedHistory.split('\tmoved from #').length - 1} status-log line(s) copied to the kept row`);
    console.log(`✅ Written to ${APPS_FILE} (backup: ${backupPath})`);
    committed = true;
  }
} else if (!pendingValid) {
  console.error('Refusing to mutate tracker while pending follow-up moves file is unreadable.');
} else if (DRY_RUN) {
  console.log('(dry-run — no changes written)');
} else {
  console.log('✅ No duplicates found');
}
preLiveNums = new Set(entries.map(e => e.num));
liveNums = new Set(entries.filter(e => !committed || !linesToRemove.has(e.lineIdx)).map(e => e.num));
} finally {
  trackerTransaction?.close();
}

// After the tracker lock is released: both hooks re-read the row this run
// wrote, and the follow-up seeder takes its own lock.
if (pendingValid) {
try {
  // The removed rows' follow-ups, contacts, salary observations and
  // active-interviews references belong to the row that kept their place.
  // Left under the old number the kept row shows none, and the Applied seeding
  // below would start its cadence over. A move that fails is kept in a small
  // pending file beside the tracker so a later run completes it.
  // Salary observations and active interviews sit in the tracker's workspace.
  // RAW_APPS_FILE, so a symlinked tracker keeps the workspace it is linked from.
  const workspaceRoot = resolveWorkspaceRoot(RAW_APPS_FILE);
  const movers = {
    contacts: async (moves) => {
      const { rekeyContacts } = await import('./lib/contacts-rekey.mjs');
      const { moved } = await rekeyContacts(join(dirname(APPS_FILE), 'contacts.tsv'), moves, { live: liveNums });
      if (moved > 0) console.log(`📇 ${moved} contact${moved === 1 ? '' : 's'} moved to the kept row`);
    },
    followups: async (moves) => {
      const { recordFollowupRedirects } = await import('./followup-seed.mjs');
      const { moved } = await recordFollowupRedirects(moves, {
        followupsPath: process.env.CAREER_OPS_FOLLOWUPS || join(dirname(APPS_FILE), 'follow-ups.md'),
      });
      if (moved > 0) console.log(`📅 ${moved} follow-up redirect${moved === 1 ? '' : 's'} recorded for the kept row`);
    },
    salary: async (moves) => {
      const { copySalaryObservations, observationsPath } = await import('./salary-gap.mjs');
      const { moved } = copySalaryObservations(observationsPath(workspaceRoot), moves, { live: liveNums });
      if (moved > 0) console.log(`💵 ${moved} salary observation${moved === 1 ? '' : 's'} copied to the kept row`);
    },
    interviews: async (moves) => {
      const { rekeyTrackerRefs, interviewsPath } = await import('./tracker-sync-check.mjs');
      const { moved } = rekeyTrackerRefs(interviewsPath(workspaceRoot), moves, { live: liveNums });
      if (moved > 0) console.log(`🗓️  ${moved} active-interviews reference${moved === 1 ? '' : 's'} moved to the kept row`);
    },
  };
  const MOVE_LABELS = { contacts: 'contacts', followups: 'follow-ups', salary: 'salary observations', interviews: 'active-interviews references' };
  const fresh = committed ? removedInto : [];
  if (!DRY_RUN && (fresh.length > 0 || Object.values(pending).some(list => list.length > 0))) {
    const left = Object.fromEntries(Object.keys(movers).map(k => [k, []]));
    const failures = [];
    for (const [kind, move] of Object.entries(movers)) {
      // Drop stale pending moves whose source number has since been reused by a live application.
      const moves = [...pending[kind].filter(m => !preLiveNums.has(m.from)), ...fresh];
      if (moves.length === 0) continue;
      try {
        await move(moves);
      } catch (err) {
        left[kind] = moves;
        failures.push({ kind, message: err.message });
      }
    }
    let saved = true;
    try {
      const pendingOutStat = lstatOrNull(pendingPath);
      if (pendingOutStat && (pendingOutStat.isSymbolicLink() || !pendingOutStat.isFile())) {
        throw new Error(`Refusing unsafe pending moves path (symlink or non-regular file): ${pendingPath}`);
      }
      if (Object.values(left).some(list => list.length > 0)) writeFileAtomic(pendingPath, JSON.stringify(left));
      else if (pendingOutStat) unlinkSync(pendingPath);
    } catch (err) {
      saved = false;
      process.exitCode = 1;
      console.error(`⚠ pending moves could not be saved (${pendingPath}): ${err.message}`);
    }
    for (const { kind, message } of failures) {
      console.error(`⚠ ${MOVE_LABELS[kind]} were not moved to the kept row (${saved ? 'kept for the next run' : 'not saved, so the next run will not retry'}): ${message}`);
    }
  }
  if (committed) {
    for (const p of promotions) {
      const to = resolveCanonicalState(p.to, CANONICAL_STATES);
      const keeper = { ...p.keeper, status: p.to };
      if (to === 'Applied') await statusHooks.seedFollowupOnApplied(keeper.num, { trackerPath: APPS_FILE, expectRow: keeper });
      if (to === 'Interview') statusHooks.archiveJdOnInterview(keeper, { trackerPath: APPS_FILE });
    }
  }
} finally {
  for (const release of releaseClaims) release();
}
}

// Off unless a test asks. The counts are how many times the keys were built,
// so a pair loop that recomputes them fails the bound instead of only looking
// slower. Quiet on a normal run: stderr stays what callers already parse.
if (process.env.CAREER_OPS_DEDUP_STATS === '1') {
  console.error(`dedup-stats normalizes=${ids.stats.normalizes} urlKeys=${ids.stats.urlKeys} pairs=${pairsCompared}`);
}
