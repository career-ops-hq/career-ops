#!/usr/bin/env node
/**
 * verify-pipeline.mjs — Health check for career-ops pipeline integrity
 *
 * Checks:
 * 1. All statuses are canonical (per states.yml)
 * 2. No duplicate company+role entries
 * 3. All report links point to existing files
 * 4. Scores match format X.XX/5 or N/A or DUP
 * 5. All rows have proper pipe-delimited format
 * 6. No pending TSVs in tracker-additions/ (only in merged/ or archived/)
 * 7. No markdown bold in scores
 * 8. Stale report-number reservation sentinels are garbage-collected
 * 9. No two report files cover the same company+role (warning — see #1425)
 * 10. Every report file has a tracker row referencing it (warning — see #1425)
 * 11. Via channel consistency (see #1596)
 * 12. No # value reused across 2+ tracker rows (error — see #1704)
 * 13. applications.md <-> active-interviews.md status sync (see #1504)
 * 14. data/follow-ups.md table schema (see #2971)
 * 15. portals.yml entries no provider claims (see #3251)
 * 16. No invisible control characters in tracker cells (error — see #3892)
 * 17. JD archive coverage — check-jd-archive.mjs's findings (warning/error — see #4525)
 * 18. Output filename standard — check-output-names.mjs's findings (warning — see #6667)
 * 19. Row URL matches its linked report: verify-tracker-url-match.mjs's findings (error, see #6061)
 * 20. No follow-up or contacts ledger left where an older layout wrote it (warning — see #9088)
 *
 * Every error/warning is followed by a one-line `→ fix:` hint (#5796), printed
 * once per kind. Pass --no-hints for the bare, hint-free output.
 *
 * Run: node career-ops/verify-pipeline.mjs [--no-hints]
 */

import { readFileSync, readdirSync, existsSync, mkdirSync, unlinkSync, statSync } from 'fs';
import { validateFlags } from './lib/cli-flags.mjs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { followupsPath, getCareerOpsRoot, resolveTrackerPath, strayLedgers } from './path-resolver.mjs';
import {
  looksLikeScoreCell, isSeparatorRow, isHeaderRow, resolveColumns, detectColumns, parseTrackerRow, LEGACY_COLMAP,
  normalizeTextKey, normalizeVia, unwrapReportUrlToken, parseMarkdownLinks,
  extractReqNumber, extractCellUrl, isUnsetUrlCell, splitTrackerCells,
} from './tracker-parse.mjs';
import {
  CONTROL_CHARS, findDeadReportLink, trackerLinkDirsFor, corporateFormTokensMatch, MIN_STEM_CHARS,
  resolveWorkspaceRoot, containedReportFile, reportUrlToken,
} from './tracker-utils.mjs';
import { normalizeUrl, postingUrlRelation } from './url-key.mjs';
import { checkTrackerSync } from './tracker-sync-check.mjs';
import { normalizeStatus } from './followup-cadence.mjs';
import { checkFollowupsSchema } from './stats.mjs';
import { loadCanonicalStates, stripStatusDecoration } from './tracker-utils.mjs';
import { checkJdArchive } from './check-jd-archive.mjs';
import { checkOutputNames } from './check-output-names.mjs';
import { runCheck as checkTrackerUrlMatch } from './verify-tracker-url-match.mjs';
import { loadMachineSummary } from './lib/machine-summary.mjs';
import { summaryText } from './lib/machine-summary-section.mjs';

const USAGE = `Usage: node verify-pipeline.mjs [--no-hints]

Checks the tracker, reports and pipeline for integrity problems, and removes
stale report-number reservations as it goes.

  --no-hints   Leave out the one-line fix hint under each finding.
  --help, -h   Show this help and exit without checking anything.`;

// Before anything else: this script deletes stale sentinels as it checks, so
// a run asked only for help, or started with a mistyped flag, must not reach it.
validateFlags(process.argv.slice(2), ['--no-hints', '--help', '-h'], USAGE);

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const CAREER_OPS = getCareerOpsRoot();
// Support both layouts: data/applications.md (boilerplate) and applications.md (original).
// CAREER_OPS_TRACKER overrides the path (used by tests and non-standard layouts).
const APPS_FILE = resolveTrackerPath(CAREER_OPS);

const ADDITIONS_DIR = join(CAREER_OPS, 'batch/tracker-additions');
// CAREER_OPS_REPORTS overrides the reports dir (used by tests, mirrors CAREER_OPS_TRACKER).
const REPORTS_DIR = process.env.CAREER_OPS_REPORTS
  ? resolve(CAREER_OPS, process.env.CAREER_OPS_REPORTS)
  : join(CAREER_OPS, 'reports');
// CAREER_OPS_JDS overrides the jds/ dir (used by tests, mirrors CAREER_OPS_REPORTS).
const JDS_DIR = process.env.CAREER_OPS_JDS
  ? resolve(CAREER_OPS, process.env.CAREER_OPS_JDS)
  : join(CAREER_OPS, 'jds');
const STATES_FILE = existsSync(join(CODE_ROOT, 'templates/states.yml'))
  ? join(CODE_ROOT, 'templates/states.yml')
  : join(CODE_ROOT, 'states.yml');

// Ensure required directories exist (fresh setup)
mkdirSync(join(CAREER_OPS, 'data'), { recursive: true });
mkdirSync(REPORTS_DIR, { recursive: true });

// Canonical states — loaded from templates/states.yml, the single source of truth.
const _canonicalStates = loadCanonicalStates(STATES_FILE);
const CANONICAL_STATUSES = new Set(_canonicalStates.map(s => s.id));
const ALIASES = Object.fromEntries(
  _canonicalStates.flatMap(s => s.aliases.map(a => [a.toLowerCase(), s.id]))
);

let errors = 0;
let warnings = 0;

// Optional one-line fix hint (#5796). Printed as an indented "→ fix:" line under
// the finding. Repeated findings of the same kind share one hint string, so it
// is printed under the first of them only — a tracker with hundreds of identical
// findings does not print hundreds of identical hints. Hints are static text
// (no row data) for exactly that reason. `--no-hints` restores the previous
// output byte-for-byte. Counts and exit codes never depend on hints.
const SHOW_HINTS = !process.argv.includes('--no-hints');
const printedHints = new Set();
function printHint(hint) {
  if (!SHOW_HINTS || !hint || printedHints.has(hint)) return;
  printedHints.add(hint);
  console.log(`   → fix: ${hint}`);
}
function error(msg, hint) { console.log(`❌ ${msg}`); printHint(hint); errors++; }
function warn(msg, hint) { console.log(`⚠️  ${msg}`); printHint(hint); warnings++; }
function ok(msg) { console.log(`✅ ${msg}`); }

// --- Read applications.md ---
// Checks 15 and 20 run first: neither needs a tracker, and returning here used
// to skip an unknown provider in portals.yml and an unread ledger.
if (!existsSync(APPS_FILE)) {
  await checkPortalsCoverage();
  checkStrayLedgers();
  console.log('\n📊 No applications.md found. This is normal for a fresh setup.');
  console.log('   The file will be created when you evaluate your first offer.\n');
  if (errors > 0) {
    console.log('\n' + '='.repeat(50));
    console.log(`📊 Pipeline Health: ${errors} errors, ${warnings} warnings`);
    console.log('🔴 Pipeline has errors — fix before proceeding');
    process.exit(1);
  }
  process.exit(0);
}
const content = readFileSync(APPS_FILE, 'utf-8');
const lines = content.split('\n');

// Map columns by header name so the checks work whether the tracker uses the
// original 9-column layout or a customized one with an extra column (e.g. a
// Location column after Role). Fixed-position indexing would otherwise read
// Location where Score is expected and flag false errors. Falls back to the
// legacy fixed layout when no recognizable header row is found.
//
// Sourced from tracker-parse.mjs rather than re-declared here: this file used
// to carry its own copy of LEGACY_COLMAP, HEADER_ALIASES and detectColumns, so
// a fix to the shared module left verify-pipeline reading a different layout
// than merge-tracker wrote — the drift tracker-parse.mjs exists to prevent, and
// the same half-application #1291 was filed for.
//
// allowIndentation: the row loop below reads indented rows, because set-status
// and merge-tracker write them (#9269). Detecting the header without the same
// allowance skipped an indented header and fell back to the fixed nine-column
// order, so a tracker with a Location column reported "Invalid score format:
// \"Berlin\"" against a perfectly good row - the row was read, its columns were
// not.
//
// Flush left first, indented only as a fallback: an indented EXAMPLE table above
// the live tracker (a shape users write) would otherwise be detected first and
// lend the live rows its own column order.
//
// The indented fallback is the tracker's OWN header, not any indented header in
// the file: it has to be the first table row, with the separator directly under
// it, and the row under that has to be an APPLICATION rather than a sample. A
// worked example is written exactly like a header (header, separator, one sample
// row), so without the application check an example above headerless rows lends
// its column order to the real rows. The application check is the one
// resolveColumns() already applies with allowLegacyHeader: a row whose num cell
// parses to a positive number.
const indentedTrackerHeader = () => {
  const at = lines.findIndex(line => typeof line === 'string' && line.trimStart().startsWith('|'));
  if (at < 0) return null;
  const header = lines[at];
  if (!/^\s+\|/.test(header)) return null;
  const separator = lines[at + 1];
  const firstRow = lines[at + 2];
  if (typeof separator !== 'string' || !isSeparatorRow(separator.trim())) return null;
  if (typeof firstRow !== 'string' || !firstRow.trimStart().startsWith('|')) return null;
  const map = detectColumns([header], { allowIndentation: true });
  if (!map) return null;
  const first = parseTrackerRow(firstRow.trim(), map, { allowIndentation: true });
  return first && first.num > 0 ? map : null;
};
const COLMAP = detectColumns(lines) ?? indentedTrackerHeader() ?? LEGACY_COLMAP;
const MAX_IDX = Math.max(...Object.values(COLMAP));

const entries = [];
for (const line of lines) {
  // Indented and tab-separated rows are live applications to set-status and
  // merge-tracker, so they must be checked here too (#9269).
  if (!line.trimStart().startsWith('|')) continue;
  const parts = splitTrackerCells(line.trimStart()).map(s => s.trim());
  if (parts.length <= MAX_IDX) continue;
  const num = parseInt(parts[COLMAP.num]);
  if (isNaN(num)) continue;
  entries.push({
    num,
    date: parts[COLMAP.date],
    company: parts[COLMAP.company],
    via: COLMAP.via != null ? parts[COLMAP.via] : '',
    role: parts[COLMAP.role],
    location: COLMAP.location != null ? parts[COLMAP.location] : '',
    score: parts[COLMAP.score],
    status: parts[COLMAP.status],
    pdf: parts[COLMAP.pdf],
    report: parts[COLMAP.report],
    notes: COLMAP.notes != null ? (parts[COLMAP.notes] || '') : '',
    url: COLMAP.url != null ? extractCellUrl(parts[COLMAP.url]) : '',
  });
}

console.log(`\n📊 Checking ${entries.length} entries in applications.md\n`);

// --- Check 1: Canonical statuses ---
let badStatuses = 0;
for (const e of entries) {
  // The bold and the date have checks of their own below. This one asks whether
  // the state under them is known, as every reader resolves it.
  const statusOnly = stripStatusDecoration(e.status).toLowerCase();

  if (!CANONICAL_STATUSES.has(statusOnly) && !ALIASES[statusOnly]) {
    error(`#${e.num}: Non-canonical status "${e.status}"`,
      "run node normalize-statuses.mjs (maps known aliases); for an unknown word set a state from templates/states.yml with node set-status.mjs --row <tracker#> <State>");
    badStatuses++;
  }

  // Check for markdown bold in status
  if (e.status.includes('**')) {
    error(`#${e.num}: Status contains markdown bold: "${e.status}"`,
      "run node normalize-statuses.mjs to strip the ** markers (add --dry-run to preview)");
    badStatuses++;
  }

  // Check for dates in status
  if (/\d{4}-\d{2}-\d{2}/.test(e.status)) {
    error(`#${e.num}: Status contains date: "${e.status}" — dates go in date column`,
      "run node normalize-statuses.mjs to leave the state in the status cell and move the dated cell to Notes (add --dry-run to preview)");
    badStatuses++;
  }
}
if (badStatuses === 0) ok('All statuses are canonical');

// --- Check 2: Duplicates ---
const companyRoleMap = new Map();
const roleMap = new Map();
let dupes = 0;
for (const e of entries) {
  // Unicode-aware (#2393): an [a-z0-9] strip erases non-Latin scripts outright,
  // so every Japanese company and every Japanese role keyed to '' and unrelated
  // rows were reported as "possible duplicates".
  // Company '?' (unknown end employer, #1596) means company+role alone cannot
  // tell two postings apart: fold in Via (the agency), the only field that
  // separates genuinely different anonymous openings.
  const key = String(e.company || '').trim() === '?'
    ? normalizeTextKey(e.company) + '::' + normalizeTextKey(e.role) + '::' + normalizeTextKey(e.via)
    : normalizeTextKey(e.company) + '::' + normalizeTextKey(e.role);
  if (!companyRoleMap.has(key)) companyRoleMap.set(key, []);
  companyRoleMap.get(key).push(e);
  if (String(e.company || '').trim() !== '?') {
    const roleKey = normalizeTextKey(e.role);
    const companyKey = normalizeTextKey(e.company);
    const tokens = normalizeTextKey(e.company, ' ').split(' ').filter(Boolean);
    if (!roleMap.has(roleKey)) roleMap.set(roleKey, new Map());
    const buckets = roleMap.get(roleKey);
    const bucketKey = companyKey.slice(0, MIN_STEM_CHARS);
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push({ entry: e, companyKey, tokens });
  }
}
// Two rows are different openings when they carry distinct requisition IDs,
// or two posting URLs that name different postings: the rule dedup-tracker.mjs
// applies before it keeps both rows. A row's posting URL is its URL cell, or
// else its report's **URL:** header (the default tracker has no URL cell). A
// missing ID or URL is not enough to rule out a duplicate.
const REPORTS_ROOT = resolveWorkspaceRoot(APPS_FILE);
const postingUrls = new Map();
function postingUrl(e) {
  if (!isUnsetUrlCell(e.url)) return e.url;
  if (!postingUrls.has(e.report)) {
    let url = '';
    try {
      url = reportUrlToken(containedReportFile(e.report, REPORTS_ROOT));
    } catch {
      // Unreadable report: no URL is known, so the pair still warns.
    }
    postingUrls.set(e.report, url);
  }
  return postingUrls.get(e.report);
}
function distinctOpenings(a, b) {
  const reqA = extractReqNumber(a.notes);
  const reqB = extractReqNumber(b.notes);
  if (reqA && reqB && reqA !== reqB) return true;
  return postingUrlRelation(postingUrl(a), postingUrl(b)) === 'distinct';
}
for (const [key, group] of companyRoleMap) {
  if (group.length > 1) {
    let hasPossibleDuplicate = false;

    for (let i = 0; i < group.length && !hasPossibleDuplicate; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (!distinctOpenings(group[i], group[j])) {
          hasPossibleDuplicate = true;
          break;
        }
      }
    }

    if (hasPossibleDuplicate) {
      warn(`Possible duplicates: ${group.map(e => `#${e.num}`).join(', ')} (${group[0].company} — ${group[0].role})`,
        "run node dedup-tracker.mjs --dry-run to preview a merge; if they are genuinely different openings, put each req/job ID in the notes column or each posting URL in its report so they stay distinct");
      dupes++;
    }
  }
}
// Exact groups above retain their existing warnings. Compare different company
// keys pairwise as well: corporate-form twins otherwise never meet (#4421).
// Do not cluster these matches: "Acme" matches both "Acme Solutions" and
// "Acme Technologies", but the latter two must never be reported as one group.
// The matcher guarantees matching names share this normalized prefix.
// Cache keys and tokens once per row, then compare only within that bucket.
for (const group of [...roleMap.values()].flatMap(buckets => [...buckets.values()])) {
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const left = group[i];
      const right = group[j];
      if (left.companyKey === right.companyKey
          || !corporateFormTokensMatch(left.tokens, right.tokens)) continue;
      const a = left.entry;
      const b = right.entry;
      if (distinctOpenings(a, b)) continue;
      warn(`Possible duplicates: #${a.num}, #${b.num} (${a.company} — ${a.role})`,
        "run node dedup-tracker.mjs --dry-run to preview a merge; if they are genuinely different openings, put each req/job ID in the notes column or each posting URL in its report so they stay distinct");
      dupes++;
    }
  }
}
if (dupes === 0) ok('No exact duplicates found');

// --- Check 3: Report links ---
// Markdown links resolve relative to the file that contains them, so report
// links must resolve against the tracker's own directory (see #760). For the
// transition we also accept legacy root-relative links: try the tracker dir
// first, then fall back to the repo root before flagging a link broken. A
// symlinked tracker file has two "own directories": its target's and the
// link's, which is the one editors resolve from (#5374).
const TRACKER_DIRS = trackerLinkDirsFor(CAREER_OPS);
let brokenReports = 0;
let uninspectableReports = 0;
for (const e of entries) {
  // Shared rule (tracker-utils.mjs): first link, regular file, tracker dir then
  // data root; a directory is not a report (#4748). Also used by merge-tracker
  // and fix-report-links so all three agree on which rows are broken.
  let inspectionFailure = null;
  const link = findDeadReportLink(e.report, TRACKER_DIRS, CAREER_OPS, {
    onInspectionError: (failure) => { inspectionFailure = failure; },
  });
  if (inspectionFailure) {
    // A permission or I/O error says nothing about whether the report exists,
    // so this is neither "not found" nor a valid link. The helper returns null
    // for it, and without this branch the row passed in silence (#4780).
    const codes = [...new Set(inspectionFailure.errors.map(({ error: err }) => err?.code || 'unknown error'))].join(', ');
    warn(`#${e.num}: Report could not be inspected (${codes}), so it may exist: ${inspectionFailure.link}`,
         "check read permission on the reports/ directory and the file itself; fix-report-links.mjs does not touch these rows");
    uninspectableReports++;
    continue;
  }
  if (link !== null) {
    error(`#${e.num}: Report not found: ${link}`,
          "restore the missing report file, or run node fix-report-links.mjs --dry-run to preview clearing the dead link to — (repost rows that never had a report belong here)");
    brokenReports++;
  }
}
if (brokenReports === 0 && uninspectableReports === 0) ok('All report links valid');

// --- Check 4: Score format ---
let badScores = 0;
for (const e of entries) {
  if (!looksLikeScoreCell(e.score)) {
    error(`#${e.num}: Invalid score format: "${e.score}"`,
      "the Score cell must read X.X/5, N/A or DUP; a status word there means the columns are shifted or the row came from a headerless TSV: fix that row by hand (score before status)");
    badScores++;
  }
}
if (badScores === 0) ok('All scores valid');

// --- Check 5: Row format ---
let badRows = 0;
for (const line of lines) {
  if (!line.startsWith('|')) continue;
  if (isSeparatorRow(line) || isHeaderRow(line)) continue;
  const parts = line.split('|');
  if (parts.length <= MAX_IDX) {
    error(`Row with too few columns (need ${MAX_IDX} data cols): ${line.substring(0, 80)}...`,
      "open applications.md and add the missing cells or remove the stray line; a literal | inside a cell splits it, so replace it with / or -");
    badRows++;
  }
}
if (badRows === 0) ok('All rows properly formatted');

// --- Check 6: Pending TSVs ---
let pendingTsvs = 0;
if (existsSync(ADDITIONS_DIR)) {
  // Same names merge-tracker.mjs reads: a macOS `._<name>` companion is not an addition.
  const files = readdirSync(ADDITIONS_DIR).filter(f => f.endsWith('.tsv') && !f.startsWith('._'));
  pendingTsvs = files.length;
  if (pendingTsvs > 0) {
    warn(`${pendingTsvs} pending TSVs in tracker-additions/ (not merged)`,
      "run node merge-tracker.mjs (add --dry-run to preview)");
  }
}
if (pendingTsvs === 0) ok('No pending TSVs');

// --- Check 7: Bold in scores ---
let boldScores = 0;
for (const e of entries) {
  if (e.score.includes('**')) {
    warn(`#${e.num}: Score has markdown bold: "${e.score}"`,
      "remove the ** markers from the Score cell by hand (e.g. **4.2/5** -> 4.2/5)");
    boldScores++;
  }
}
if (boldScores === 0) ok('No bold in scores');

// --- Check 8: Stale report-number sentinels (GC) ---
// reserve-report-num.mjs drops NNN-RESERVED.md files in reports/ when a
// number is claimed.  If the process crashed before writing the real report
// and deleting the sentinel it will linger.  Sentinels older than 4 h are
// stale; remove them here so they don't skew the next slot allocation.
const SENTINEL_MAX_AGE_MS = 4 * 60 * 60 * 1000;
let staleSentinels = 0;
if (existsSync(REPORTS_DIR)) {
  const now = Date.now();
  for (const name of readdirSync(REPORTS_DIR)) {
    if (!name.endsWith('-RESERVED.md')) continue;
    const full = join(REPORTS_DIR, name);
    try {
      const { mtimeMs } = statSync(full);
      if (now - mtimeMs > SENTINEL_MAX_AGE_MS) {
        unlinkSync(full);
        warn(`Removed stale reservation sentinel: ${name}`,
          "nothing to do: it was older than 4 h and has already been deleted; if it recurs, a worker crashed between reserve-report-num.mjs and writing its report");
        staleSentinels++;
      }
    } catch {
      // Already gone between readdir and stat — fine.
    }
  }
}
if (staleSentinels === 0) ok('No stale reservation sentinels');

// --- Check 9: Duplicate reports for the same company+role (#1425) ---
// Two concurrent evaluators can each write a report for the same role.
// merge-tracker dedups the TRACKER, but nothing watched reports/ itself.
// Warning-level, not error: duplicates can be legitimate (re-evaluation
// after a JD change).
const REPORT_FILE_RE = /^(\d+)-(.+)-\d{4}-\d{2}-\d{2}\.md$/;
// Shares normalizeTextKey with Check 2 so the two checks fold text the same
// way (#2393). That is where the guarantee ends: this check keys off the
// FILENAME slug, already ASCII by the time a report is written, while Check 2
// keys off the tracker's Company column with the original spelling intact. So
// the two can and do disagree — `İstanbul Tekstil` vs `Istanbul Tekstil` is
// flagged here and not there, because the dotted I survives in one input and
// not the other. Sharing a normalizer is not sharing a contract when the
// callers feed it different things. Pinned in test-all.mjs.
const normalizeKey = normalizeTextKey;

// Role comes from the report body: the Machine Summary YAML fence when
// present (field names are exact by contract), else the title line
// "# Evaluación: {Company} — {Role}". Reports where neither parses are
// skipped rather than grouped by company alone, which would false-positive
// on two different roles at the same company.
function extractRole(reportContent) {
  const role = summaryText(loadMachineSummary(reportContent)?.role);
  if (role) return role;
  const title = reportContent.split('\n').find(l => l.startsWith('# '));
  if (title) {
    const parts = title.split(/[—–]/);
    if (parts.length >= 2 && parts[parts.length - 1].trim()) return parts[parts.length - 1].trim();
  }
  return null;
}

// Canonical posting-URL key of a report, or '' when it carries none.
// Same extraction as merge-tracker.mjs resolveReportUrl(): `**URL:**` is
// matched anywhere on the line, not from column 0, because the documented
// header is inline (`**Score:** 4.1/5 | **URL:** https://… | **PDF:** …`);
// `[ \t]*` and `\S+` cannot cross a newline, so an empty header cannot
// capture the next header's text. What comes back is the normalizeUrl() key,
// never the raw text: `**URL:** N/A` (a recruiter-sourced role) has no key and
// must stay "unknown", not become a value that two reports can differ on.
function extractReportUrlKey(reportContent) {
  const m = reportContent.match(/\*\*URL:\*\*[ \t]*(\S+)/);
  if (!m) return '';
  return normalizeUrl(unwrapReportUrlToken(m[1]));
}

// Report numbers a tracker row's Report cell links: the [NNN] link text(s) and
// the NNN- prefix of the linked filename(s). Shared with Check 10.
function linkedReportNums(cell) {
  const nums = [];
  for (const link of parseMarkdownLinks(cell)) {
    if (/^\d+$/.test(link.label)) nums.push(parseInt(link.label, 10));
    const m = link.target.split(/[\\/]/).pop().match(/^(\d+)-/);
    if (m) nums.push(parseInt(m[1], 10));
  }
  return nums;
}

// A re-evaluation keeps the earlier report on the same row (#5780): both links
// in the Report cell, or merge-tracker's `Superseded report [N]` marker in
// Notes. Map each report number to the rows that keep it on record.
const SUPERSEDED_RE = /Superseded report \[(\d+)\]/gi;
const rowsByReport = new Map();
entries.forEach((e, row) => {
  const superseded = [...e.notes.matchAll(SUPERSEDED_RE)].map(m => parseInt(m[1], 10));
  for (const n of [...linkedReportNums(e.report), ...superseded]) {
    if (!rowsByReport.has(n)) rowsByReport.set(n, new Set());
    rowsByReport.get(n).add(row);
  }
});

const reportFiles = existsSync(REPORTS_DIR)
  ? readdirSync(REPORTS_DIR).filter(f => REPORT_FILE_RE.test(f))
  : [];

let dupReports = 0;
const reportsByRole = new Map();
for (const name of reportFiles) {
  const [, num, companySlug] = name.match(REPORT_FILE_RE);
  let role = null;
  let urlKey = '';
  try {
    const content = readFileSync(join(REPORTS_DIR, name), 'utf-8');
    role = extractRole(content);
    urlKey = extractReportUrlKey(content);
  } catch {
    // Unreadable report — the orphan check below still sees it.
  }
  if (!role) continue;
  const key = normalizeKey(companySlug) + '::' + normalizeKey(role);
  if (!reportsByRole.has(key)) reportsByRole.set(key, []);
  reportsByRole.get(key).push({ name, urlKey, num: parseInt(num, 10) });
}
for (const group of reportsByRole.values()) {
  if (group.length < 2) continue;
  // Two present-and-different posting URLs are proof of two openings (one
  // title posted per city, two reqs a recruiter opened with the same title),
  // the same rule merge-tracker.mjs applies before it merges a row. A missing
  // URL proves nothing, so the group is exempt only when EVERY report carries
  // a key and no two share one.
  const keys = group.map(r => r.urlKey);
  if (keys.every(Boolean) && new Set(keys).size === keys.length) continue;
  // One tracker row keeping every report on record is a re-evaluation, not a
  // concurrent-worker race. An unreferenced report, reports split across rows,
  // or two files sharing one number still warn.
  const nums = group.map(r => r.num);
  const rows = new Set(nums.flatMap(n => [...(rowsByReport.get(n) ?? [])]));
  if (new Set(nums).size === nums.length && nums.every(n => rowsByReport.has(n)) && rows.size === 1) continue;
  warn(`Duplicate reports for same company+role: ${group.map(r => r.name).join(', ')}`,
       "open both reports and delete or archive the stale one if it is a concurrent-worker duplicate; for a re-evaluation, keep both on one row (link both in its Report cell); if the openings differ, add each posting URL");
  dupReports++;
}
if (dupReports === 0) ok('No duplicate reports for the same company+role');

// --- Check 10: Orphan reports with no tracker row (#1425) ---
// Every reports/NNN-*.md should be referenced by a tracker row — by the
// [NNN] link text(s), the NNN- prefix of the linked filename(s), or (only when
// the cell carries no markdown link at all) the row's own number.
//
// The row's own number is a LAST RESORT, not a standing signal. Tracker row
// numbers and report numbers are independent counters that diverge in normal
// operation — #1733 established that a reserved report number is discarded
// when it is <= the tracker max, permanently desynchronising the two. Treating
// a row's number as a reference whenever it merely coexists with an unrelated
// link therefore masks real orphans: a row numbered 950 that legitimately
// links to report 955 also silently "references" an unrelated orphaned
// report 950. Only when the cell has no link is the row number the only signal
// available, and only then is it used.
//
// Links are matched GLOBALLY. A cell can carry more than one — "[901](…) /
// [902](…)" is the documented form for a re-evaluation that keeps both reports
// on record — and a single .match() sees only the first, so every later link
// in the cell false-positives as an orphan.
//
// A re-evaluation's earlier report is on record too: merge-tracker keeps it in
// Notes as `Superseded report [N]`, the marker Check 9 reads (#8988).
const referencedNums = new Set();
for (const e of entries) {
  for (const m of e.notes.matchAll(SUPERSEDED_RE)) referencedNums.add(parseInt(m[1], 10));
  const nums = linkedReportNums(e.report);
  if (nums.length === 0 && parseMarkdownLinks(e.report).length === 0) {
    referencedNums.add(e.num);
    continue;
  }
  for (const n of nums) referencedNums.add(n);
}

let orphanReports = 0;
for (const name of reportFiles) {
  const num = parseInt(name.match(REPORT_FILE_RE)[1], 10);
  if (!referencedNums.has(num)) {
    warn(`Orphan report — no tracker row references #${num}: reports/${name}`,
         "if the role was tracked, link the report in its row's Report cell; otherwise add it with a batch/tracker-additions TSV + node merge-tracker.mjs, or delete the report if it is a leftover duplicate");
    orphanReports++;
  }
}
if (orphanReports === 0) ok('No orphan reports');

// --- Check 11: Via channel consistency (#1596) ---
// The Via column records the intermediary (agency/recruiter firm; `—` when the
// application was direct). Unknown employers use the structural marker `?` in
// Company — never a word like "Confidential", which is locale-dependent and can
// collide with a real firm name.
let viaIssues = 0;
const CONFIDENTIAL_WORD_RE = /^(confidential|vertraulich|confidentiel|confidencial|riservato|gizli|機密|سري)$/i;
for (const e of entries) {
  const company = String(e.company || '').trim();
  const via = String(e.via || '').trim();
  if (company === '?') {
    if (COLMAP.via == null) {
      warn(`#${e.num}: unknown employer (?) but the tracker has no Via column — add it with: node merge-tracker.mjs --migrate-via`,
           "run node merge-tracker.mjs --migrate-via to add the Via column");
      viaIssues++;
    } else if (!via || via === '—') {
      error(`#${e.num}: unknown employer (?) with no Via channel — record the agency/recruiter firm`,
            "type the agency/recruiter firm into the row's Via cell in applications.md (use — only for direct applications)");
      viaIssues++;
    }
  }
  if (CONFIDENTIAL_WORD_RE.test(company)) {
    warn(`#${e.num}: company "${company}" looks like a confidentiality placeholder — use the structural marker ? (locale-invariant, can't collide with a real firm)`,
           "replace the Company cell with ? and put the agency/recruiter firm in the Via cell");
    viaIssues++;
  }
}
// Same company+role reached through different channels: both submissions are
// real, so this is a warning to the human (double-submission risk), never an
// auto-merge. Channel identity uses the shared normalizeVia() that merge-tracker
// and dedup-tracker key agencies with (#2397), so "Hays" and "HAYS " read as one
// channel while リクルート and パーソル stay two; the raw spelling is kept for
// the message. Before this, both non-Latin agencies normalized to '' and fell
// back to 'direct', hiding exactly the double-submission this check exists for.
//
// A SKIP row is not a channel (#3978). The canonical way to RESOLVE a
// cross-channel collision is the one states.yml already provides: apply
// through one channel, mark the other SKIP ("Doesn't fit, don't apply").
// Counting that row as a channel warned forever about the double submission
// the user had just avoided, with no "resolve by hand" action left that could
// clear it — so the only ways out were ignoring the check permanently or
// falsifying the Via/Company to silence it. A check correct behaviour cannot
// satisfy is worse than no check.
//
// Deliberately narrow — skip only. `discarded` is ambiguous ("Discarded by
// candidate or offer closed") and can follow a real application; `rejected`
// implies one was sent; `evaluated` is pre-decision, and warning BEFORE a
// second submission is this check's most valuable moment. All three stay
// channels. Status is read through the shared states.yml-driven
// normalizeStatus() for the same reason the column layout comes from
// tracker-parse: a local alias table here would miss the states.yml spellings
// it never got told about (geo_blocker, uygun değil) and drift from Check 1.
const isNeverSubmitted = (status) => normalizeStatus(String(status || '')) === 'skip';
const normalizeChannel = (v) => normalizeVia(v ?? '') || 'direct';
const channelsByRole = new Map();
for (const e of entries) {
  const company = String(e.company || '').trim();
  if (!company || company === '?') continue;
  if (isNeverSubmitted(e.status)) continue;
  const key = `${company.toLowerCase()}::${String(e.role || '').trim().toLowerCase()}`;
  if (!channelsByRole.has(key)) channelsByRole.set(key, new Map());
  const channels = channelsByRole.get(key);
  const norm = normalizeChannel(e.via);
  if (!channels.has(norm)) channels.set(norm, { raw: String(e.via || '').trim() || '—', num: e.num });
}
for (const [key, vias] of channelsByRole) {
  if (vias.size > 1) {
    const list = [...vias.values()];
    warn(`Cross-channel duplicate — ${key.replace('::', ' / ')} reached via ${list.map(v => v.raw).join(' AND ')} (rows ${list.map(v => `#${v.num}`).join(', ')}) — double-submission risk, resolve by hand`,
         "apply through one channel and mark the other row SKIP with node set-status.mjs --row <tracker#> SKIP (a SKIP row is not counted as a channel)");
    viaIssues++;
  }
}
if (viaIssues === 0) ok('Via channels consistent');
// --- Check 12: Duplicate tracker numbers (#1704) ---
// The # column is a row id and must be unique. Unlike Check 2 (company+role
// dedup, which can false-positive on a legitimate re-application), the SAME
// number appearing on 2+ rows is never legitimate: it means set-status.mjs
// can't tell the rows apart, and any external reference to "application #N"
// (interview-prep notes, memory, cross-links) becomes ambiguous. Pure
// addition, no existing check covers this — see #1704 for the 124-row sweep
// that found this in the wild (merge-tracker.mjs trusted a stale TSV number
// as-is whenever it exceeded that run's max, without checking it wasn't
// already used by an unrelated row merged in a separate, earlier invocation).
const numGroups = new Map();
for (const e of entries) {
  if (!numGroups.has(e.num)) numGroups.set(e.num, []);
  numGroups.get(e.num).push(e);
}
let dupeNums = 0;
for (const [num, group] of numGroups) {
  if (group.length > 1) {
    error(`Duplicate tracker number #${num} used by ${group.length} rows: ${group.map(e => `${e.company} — ${e.role}`).join(' | ')}`,
          "no automated fix is safe (other files may cite the number): renumber the newer row to max(#)+1 by hand, then check references in data/follow-ups.md and data/active-interviews.md");
    dupeNums++;
  }
}
if (dupeNums === 0) ok('No duplicate tracker numbers');

// --- Check 13: applications.md <-> active-interviews.md status sync (#1504) ---
// Delegates to tracker-sync-check.mjs's exported checkTrackerSync() rather than
// re-implementing the matching/two-tier resolution logic here or shelling out
// to a second process. Read-only: this only surfaces drift, it does not write
// a fix (tracker-sync-check.mjs is intentionally reporting-only for now — see
// its module header).
let syncResult;
try {
  syncResult = checkTrackerSync({ appsFile: APPS_FILE });
} catch (err) {
  // A check that could not RUN is a failed check, not a warning. warn() does not affect the exit
  // code, so a throw here made verify-pipeline print a notice and still exit 0 — and to anything
  // reading the exit status (CI, a cron wrapper, a pre-push hook) that is indistinguishable from
  // the invariant holding. We do not know whether the tracker is in sync; we know we failed to
  // look. The honest report is failure.
  error(`Sync check could not run — the tracker was NOT verified: ${err.message}`,
        "run node tracker-sync-check.mjs directly to see the underlying error; check data/active-interviews.md is a readable markdown table");
}

if (syncResult) {
  const tier1Mismatches = syncResult.mismatches.filter(m => m.resolution === 'auto-tier1');
  const tier2Mismatches = syncResult.mismatches.filter(m => m.resolution === 'needs-review-tier2');
  const unmatchedRows = syncResult.mismatches.filter(m => m.resolution === 'unmatched');

  for (const m of tier1Mismatches) {
    warn(`Sync drift (auto-resolvable): ${m.company} — ${m.role}: applications.md="${m.applicationsStatus}" vs active-interviews.md="${m.activeInterviewsStatus}" -> suggest "${m.suggestedStatus}" in ${m.staleIn} (run node tracker-sync-check.mjs for details)`,
         m.staleIn === 'applications.md'
           ? "applications.md is the stale file: apply the suggested status with node set-status.mjs --row <tracker#> <State>; node tracker-sync-check.mjs shows details"
           : "active-interviews.md is the stale file: edit its status cell by hand (set-status.mjs does not write that file); node tracker-sync-check.mjs shows details");
  }
  for (const m of tier2Mismatches) {
    warn(`Sync drift (needs human review): ${m.company} — ${m.role}: applications.md="${m.applicationsStatus}" (${m.applicationsLastModified || 'no blame info'}) vs active-interviews.md="${m.activeInterviewsStatus}" (${m.activeInterviewsLastModified || 'no blame info'})`,
         "decide which file is current (run node tracker-sync-check.mjs for git-blame dates), then bring the other in line; use node set-status.mjs --row <tracker#> <State> for applications.md");
  }
  for (const m of unmatchedRows) {
    warn(`Sync check: active-interviews.md row for "${m.company}" — "${m.role}" could not be matched to a tracker row (${m.note})`,
         'make the company/role in active-interviews.md match the tracker row, or add a "#N in tracker" reference in its Notes cell');
  }
  if (tier1Mismatches.length === 0 && tier2Mismatches.length === 0 && unmatchedRows.length === 0) {
    ok(syncResult.summary.total > 0
      ? 'applications.md and active-interviews.md are in sync'
      : 'No active-interviews.md rows to sync-check');
  }
}

// --- Check 14: data/follow-ups.md table schema (#2971) ---
// stats.mjs (computeFollowupStats) and followup-cadence.mjs both read this table
// positionally, in the shape modes/followup.md documents, and both skip any row
// whose num/appNum cells don't parse as integers. A table written with a
// different column order therefore reports as ZERO follow-ups in both tools,
// silently — indistinguishable from a file where nothing has been logged yet.
// Follow-up compliance is exactly the number a user consults to decide whether
// their follow-ups are working, so a silent zero is actively misleading. This is
// the only place that difference is visible.
//
// The same resolver the two consumers use: the check exists to predict what
// they will do, so it has to read the same file they read.
const FOLLOWUPS_FILE = followupsPath(CAREER_OPS);
const FOLLOWUPS_COLUMNS = '| num | appNum | date | company | role | channel | contact | notes |';
if (!existsSync(FOLLOWUPS_FILE)) {
  ok('No follow-ups.md yet — nothing to schema-check');
} else {
  const fups = checkFollowupsSchema(readFileSync(FOLLOWUPS_FILE, 'utf-8'));
  if (fups.pipeLines === 0) {
    ok('follow-ups.md has no table rows yet');
  } else if (!fups.sawSeparator) {
    error(`follow-ups.md has table rows but no header delimiter row, so every row is skipped — expected ${FOLLOWUPS_COLUMNS} (see modes/followup.md)`,
          `add the | --- | delimiter row directly under the header in ${FOLLOWUPS_FILE}`);
  } else if (fups.dataRows === 0) {
    ok('follow-ups.md has no logged follow-ups yet');
  } else if (fups.parsed === 0) {
    error(`follow-ups.md: none of its ${fups.dataRows} row(s) parse, so stats.mjs and followup-cadence.mjs will both report zero follow-ups — expected column order ${FOLLOWUPS_COLUMNS} (see modes/followup.md)`,
          `reorder the columns in ${FOLLOWUPS_FILE} to the documented order and make num and appNum integers`);
  } else if (fups.unparsedLines.length > 0) {
    warn(`follow-ups.md: ${fups.unparsedLines.length} of ${fups.dataRows} rows will be skipped by stats.mjs and followup-cadence.mjs (line${fups.unparsedLines.length === 1 ? '' : 's'} ${fups.unparsedLines.join(', ')}) — expected ${FOLLOWUPS_COLUMNS}`,
         `fix the listed lines in ${FOLLOWUPS_FILE} so num and appNum are integers in the documented column order`);
  } else {
    ok(`follow-ups.md schema valid (${fups.parsed} logged follow-up${fups.parsed === 1 ? '' : 's'})`);
  }
}

// --- Check 15: portals.yml entries no provider claims (#3251) ---
// Coverage rot is invisible from every other check here: an entry with
// `enabled: true` and a careers_url nothing matches reads as a tracked company
// in the config and contributes zero postings on every scan. Twelve of those
// were live on 2026-08-26, one of them a company whose real board existed and
// was one character off the slug in the file.
//
// Only the OFFLINE half of audit-portals.mjs runs here — provider resolution is
// pure config matching, so this check stays as fast and network-free as the rest
// of verify-pipeline. The live half (does the board answer, and with whose
// jobs?) needs 170 fetches and stays a separate command: `node audit-portals.mjs`.
//
// portals.yml is user-layer and gitignored, so its absence is not a finding.
// Also called before the fresh-setup return, so a tracker-less checkout still
// hears about an unknown provider. The body stays here so a tracker that exists
// keeps this check in its original place.
async function checkPortalsCoverage() {
  const PORTALS_FILE = process.env.CAREER_OPS_PORTALS || join(CAREER_OPS, 'portals.yml');
  if (!existsSync(PORTALS_FILE)) {
    ok('No portals.yml yet — nothing to coverage-check');
  } else {
    try {
      const { findUnclaimedEntries } = await import('./audit-portals.mjs');
      const { loadProviders } = await import('./providers/_registry.mjs');
      const { mergeProviderPlugins } = await import('./plugins/_engine.mjs');
      const { loadYaml } = await import('./lib/yaml-document.mjs');

      const cfg = loadYaml(readFileSync(PORTALS_FILE, 'utf-8')) || {};
      // Both sections, because scan.mjs resolves both through the same registry:
      // an unclaimed aggregator board is exactly as dead as an unclaimed company.
      const entries = [
        ...(Array.isArray(cfg.tracked_companies) ? cfg.tracked_companies : []),
        ...(Array.isArray(cfg.job_boards) ? cfg.job_boards : []),
      ];
      // providers/ and plugins/ both ship in the code layer — resolve them from
      // CODE_ROOT (scan.mjs does the same). Without mergeProviderPlugins() the
      // health check sees only providers/*.mjs and reports every enabled
      // plugin-provider entry as an unknown provider that "never scans", while
      // the scanner resolves and scans it (#4026). No-op for a plugin-free
      // install: mergeProviderPlugins returns before any work when
      // config/plugins.yml is absent.
      const providers = await loadProviders(join(CODE_ROOT, 'providers'));
      await mergeProviderPlugins(providers, { root: CODE_ROOT, dataRoot: CAREER_OPS });
      const { silent, handoff, unknownProvider } = findUnclaimedEntries(entries, providers);

      // findUnclaimedEntries silently skips an entry with no (or blank) `name` —
      // it can't report what it can't label. Without this, that entry vanishes
      // from silent/handoff/unknownProvider entirely, and the enabled count
      // below (which doesn't share the same eligibility rule) would still
      // include it — so a malformed entry never gets a provider check AND the
      // "All N entries resolve" success line claims it as resolved anyway.
      const malformed = entries.filter(e => e && e.enabled !== false && (typeof e.name !== 'string' || !e.name.trim()));
      for (const e of malformed) {
        warn(`portals.yml: an enabled entry has no name (careers_url: ${e.careers_url || 'none'}) — it cannot be provider-checked; give it a name`,
             "add a name: field to that portals.yml entry, or set enabled: false");
      }

      for (const e of unknownProvider) {
        error(`portals.yml: "${e.name}" sets an unknown provider — ${e.error}. The entry never scans (see providers/ for valid ids)`,
              "correct the provider: value in portals.yml to an id from providers/, or remove the field to auto-detect");
      }
      for (const e of silent) {
        warn(`portals.yml: "${e.name}" is enabled but no provider claims ${e.careers_url || 'its careers_url'} — scan.mjs skips it on every run without naming it (run node audit-portals.mjs)`,
           "run node audit-portals.mjs for the per-entry diagnosis; fix the careers_url or set enabled: false");
      }
      if (silent.length === 0 && unknownProvider.length === 0 && malformed.length === 0) {
        const enabled = entries.filter(e => e && e.enabled !== false).length;
        ok(handoff.length > 0
          ? `All ${enabled - handoff.length} scannable portals.yml entries resolve to a provider (${handoff.length} on websearch handoff)`
          : `All ${enabled} enabled portals.yml entries resolve to a provider`);
      }
    } catch (err) {
      // A check that could not run is a failed check, as for the sync check
      // below: warn() leaves the exit code at 0, so a portals.yml that no longer
      // parses read as a pass, and its unknown-provider errors went unreported.
      error(`Portal coverage check could not run — portals.yml was NOT checked: ${err.message}`,
           "check portals.yml parses as YAML and run node audit-portals.mjs for the underlying error");
    }
  }
}

await checkPortalsCoverage();

// --- Check 16: invisible control bytes already in tracker cells (#3892) ---
// cell() in tracker-utils.mjs strips these on the way in, which stops new ones
// entering but can do nothing about the ones already written. This is the only
// place such a byte is visible at all: it shifts or truncates the positional
// `split('|')` parse, so a row silently reads as a different row or drops out
// of a count entirely, while every renderer of the table — markdown, GitHub,
// the web dashboard — shows the cell as correct. The corruption surfaces much
// later as an unrelated arithmetic discrepancy with no trail back to the cause.
//
// Read off the RAW lines rather than the parsed `entries`, so a byte in a
// column this file has no field for is caught too, and reported with the file
// line number: a shifted parse is exactly the situation where the row's own #
// cell is the thing not to trust.
//
// CONTROL_CHARS is imported, never re-declared — a second copy of the range
// would let the write path and this detector disagree about what counts.
let controlByteRows = 0;
for (let i = 0; i < lines.length; i++) {
  if (!lines[i].startsWith('|')) continue;
  // .match() with a /g regex resets lastIndex; .test() would not, and would
  // then skip every other offending row.
  const found = lines[i].match(CONTROL_CHARS);
  if (!found) continue;
  const points = [...new Set(found.map(c => `U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`))];
  error(`applications.md line ${i + 1}: tracker row contains invisible control character(s) ${points.join(', ')} — delete them; they render as nothing in every view but shift the positional column parse`,
        "delete the invisible bytes from that line (retype the affected cell); no tool strips them from existing rows");
  controlByteRows++;
}
if (controlByteRows === 0) ok('No control characters in tracker cells');

// --- Check 17: JD archive coverage (#4525) ---
// check-jd-archive.mjs is a plain local filesystem scan — no network, no cost
// reason to keep it as a command a user has to remember to run separately the
// way audit-portals.mjs's live half justifiably is. Its own CLI already
// distinguishes two severities and this mirrors that split exactly:
// `missing-jd-archive` is what its own exit code treats as hard (a SENT
// application with no archived JD and no terminal status to excuse it), so it
// reports here as an error; `jd-archive-review-due` is explicitly soft in its
// own source (a still-live/unresolved row, not yet a confirmed miss), so it
// reports as a warning, same as this file's own Check 9/10 warnings.
const jdArchiveResult = checkJdArchive(REPORTS_DIR, JDS_DIR, { trackerPath: APPS_FILE, statesPath: STATES_FILE });
const jdArchiveMissing = jdArchiveResult.findings.filter(f => f.type === 'missing-jd-archive');
const jdArchiveReviewDue = jdArchiveResult.findings.filter(f => f.type === 'jd-archive-review-due');
for (const f of jdArchiveMissing) error(`${f.file}: ${f.detail}`,
  'run node check-jd-archive.mjs for details; paste the JD into the report under ## Job Description (archived verbatim), or archive it with node archive-posting.mjs --report=N');
for (const f of jdArchiveReviewDue) warn(`${f.file}: ${f.detail}`,
  'archive the JD now while the posting is live (same fix as the missing-archive errors: node check-jd-archive.mjs for details)');
for (const w of jdArchiveResult.warnings) warn(`${w.file}: ${w.detail}`,
  'run node check-jd-archive.mjs for details on this report');
if (jdArchiveMissing.length === 0 && jdArchiveReviewDue.length === 0 && jdArchiveResult.warnings.length === 0) {
  ok(jdArchiveResult.reportsScanned === 0
    ? 'No reports yet — nothing to check for JD archives'
    : `All ${jdArchiveResult.reportsScanned} report(s) have an archived JD or a resolvable jds/ capture`);
}

// --- Check 18: output filename standard (#6667) ---
// Soft only: names with no report number keep their legacy form and are not
// judged. A name that starts with a report number is held to the standard.
const outputNamesResult = checkOutputNames(join(CAREER_OPS, 'output'), REPORTS_DIR);
for (const f of outputNamesResult.findings) warn(`output/${f.file}: ${f.message}`,
  'run node check-output-names.mjs for details; see modes/pdf.md for the naming standard');
if (outputNamesResult.findings.length === 0) {
  ok(outputNamesResult.checked === 0
    ? 'No report-numbered artifacts in output/ — nothing to check for the filename standard'
    : `All ${outputNamesResult.checked} report-numbered artifact(s) in output/ follow the filename standard`);
}

// --- Check 19: row URL matches its linked report (#6061) ---
// verify-tracker-url-match.mjs compares each row's URL cell with the **URL:**
// header of the report it links; Check 3 only proves that report exists and
// Check 9 only compares reports with each other. Error, as the script's own
// exit 1 is: it flags only two distinct employer-controlled postings, and
// skips aggregators, one-sided ?language=, missing URLs and a row that agrees
// with one of its reports.
const urlMatchResult = checkTrackerUrlMatch();
for (const m of urlMatchResult.mismatches) error(
  `#${m.num}: row URL names a different posting than its linked report ${m.reportFile}: row ${m.rowUrl}, report ${m.reportUrl}`,
  'open both and correct the row URL cell or the report header (node verify-tracker-url-match.mjs --summary lists every mismatch)');
if (urlMatchResult.mismatches.length === 0) {
  ok(urlMatchResult.checked === 0
    ? 'No rows with both a URL and a report link, nothing to compare'
    : `No row URL disagrees with its linked report (${urlMatchResult.checked} row(s) checked)`);
}

// --- Check 20: ledgers left where an older layout wrote them (#9088) ---
// Follow-ups and contacts follow the tracker's folder, so a file in data/ (or
// beside a legacy root-level tracker) goes unread. It may belong to another
// tracker, so the user decides whether to merge it.
function checkStrayLedgers() {
  let stray = null;
  try {
    stray = strayLedgers(CAREER_OPS);
  } catch (err) {
    warn(`could not look for unread follow-up or contacts ledgers: ${err.message}`, 'make that path readable, then run verify-pipeline again');
  }
  for (const { name, stray: file, resolved } of stray ?? []) {
    warn(`${file} is no longer read: this tracker's ledger is ${resolved}`,
      `if ${file} belongs to this tracker, merge its rows into ${resolved} and delete it; otherwise `
      + (name === 'follow-ups.md' ? 'set CAREER_OPS_FOLLOWUPS to this tracker\'s log (close-stale --confirm refuses until then)' : `move it out of ${dirname(file)} (dedup-tracker holds contact moves until then)`));
  }
  if (stray?.length === 0) ok('No follow-up or contacts ledger left where an older layout wrote it');
}
checkStrayLedgers();

// --- Summary ---
console.log('\n' + '='.repeat(50));
console.log(`📊 Pipeline Health: ${errors} errors, ${warnings} warnings`);
if (errors === 0 && warnings === 0) {
  console.log('🟢 Pipeline is clean!');
} else if (errors === 0) {
  console.log('🟡 Pipeline OK with warnings');
} else {
  console.log('🔴 Pipeline has errors — fix before proceeding');
}

process.exit(errors > 0 ? 1 : 0);
