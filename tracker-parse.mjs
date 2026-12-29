/**
 * tracker-parse.mjs — shared header-aware column mapping for `data/applications.md`.
 *
 * The tracker is a markdown table that several scripts read. #946/#954 made the
 * column layout customizable (e.g. an inserted Location column) by mapping
 * columns *by header name* instead of fixed position — but that logic only
 * lived in `merge-tracker.mjs`. This module is the single home for it, so every
 * reader (merge-tracker, dedup-tracker, followup-cadence, analyze-patterns)
 * tolerates the same layouts and can't drift apart.
 *
 * Indexing matches `line.split('|')`: index 0 is the empty cell before the
 * leading pipe, so the first real column ("#"/num) is index 1.
 */

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { createHash } from 'node:crypto';

/** The original fixed 9-column layout (num … notes at indices 1 … 9). */
export const LEGACY_COLMAP = {
  num: 1, date: 2, company: 3, role: 4, score: 5, status: 6, pdf: 7, report: 8, notes: 9,
};

/**
 * The content of a tracker created from nothing, the one skeleton every
 * creator writes (doctor --init-templates, merge-tracker.mjs,
 * import-tracker.mjs, and the web's application-kit route by copy). It carries
 * the URL column so posting-URL dedup works from the first merge; a tracker
 * created without it fell back to fuzzy company+role matching until someone
 * ran `merge-tracker.mjs --backfill-urls`.
 */
export const NEW_TRACKER_CONTENT = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
  '',
].join('\n');

/**
 * Header text (lowercased) → canonical field name. Includes ES aliases.
 * Loaded from tracker-aliases.json — the ONE shared alias table, which the web
 * read path (web/src/lib/tracker-table.mjs) also loads at runtime, so the two
 * can never drift (PR #1598 review). Add new aliases in the JSON, not here.
 *
 * A missing or corrupt JSON is a broken install (the file ships alongside this
 * module in SYSTEM_PATHS/BOOTSTRAP_PATHS): fail fast with an actionable
 * message rather than degrading silently — a quiet fallback here would
 * reintroduce exactly the reader drift the shared table exists to prevent.
 * (The web loader degrades to the legacy fixed order instead because it reads
 * the file from a user-configured root at request time.)
 */
export const HEADER_ALIASES = (() => {
  const src = new URL('./tracker-aliases.json', import.meta.url);
  try {
    return JSON.parse(readFileSync(src, 'utf-8'));
  } catch (e) {
    throw new Error(
      `tracker-parse.mjs: cannot load tracker-aliases.json (${e.message}). ` +
      'The file ships with career-ops next to tracker-parse.mjs — restore it ' +
      'from the repo or re-run: node update-system.mjs apply',
    );
  }
})();

/**
 * A score cell in the tracker: `N/5` or `N.N/5` (any precision), or the
 * sentinels `N/A` / `DUP` / `—` (em dash) / `-` (hyphen). Markdown bold is
 * stripped first. `—`/`-` mirror the tracker's own "no data" convention used
 * in every other column (Report, PDF, etc.) — see #1799: a backfilled entry
 * with no evaluation (e.g. a rejection for a role never run through
 * `oferta`) needs a score-cell sentinel too, not just `N/A`. A status label
 * never matches this, which is what makes it a reliable discriminator between
 * the score and status columns regardless of their order (#1427).
 */
export const SCORE_CELL_RE = /^\d+(?:\.\d+)?\/5$/;

/** @param {string} v @returns {boolean} whether the cell reads as a score. */
export function looksLikeScoreCell(v) {
  const t = String(v ?? '').replace(/\*\*/g, '').trim();
  return SCORE_CELL_RE.test(t) || t === 'N/A' || t === 'DUP' || t === '—' || t === '-';
}

function foldScoreText(s) {
  // Fullwidth digits and a fullwidth dot or comma (a CJK keyboard, or a paste
  // from Word) are the same number. Leaving them out made the regex skip to
  // the ASCII "5" after the slash, and dedup then kept that row as a 5.
  return String(s ?? '').replace(/[\uFF10-\uFF19\uFF0E\uFF0C]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code === 0xFF0E) return '.';
    if (code === 0xFF0C) return ',';
    return String.fromCharCode(code - 0xFEE0);
  });
}

/**
 * Parse numeric score from a Score cell string.
 *
 * Extracts the first number (including decimals), stripping markdown bold syntax.
 * Normalizes European decimal comma to dot. Returns 0 when no numeric value is
 * present, preserving the documented tracker 'no score' sentinel (#2803).
 *
 * @param {string} [s] - Raw score cell such as `4.2/5` or `**4.2/5**`.
 * @returns {number} Parsed score, or 0 when no numeric value is present.
 */
export function parseScore(s) {
  const m = foldScoreText(s).replace(/\*\*/g, '').match(/(\d+(?:[.,]\d+)?)/);
  return m ? parseFloat(m[1].replace(',', '.')) : 0;
}

/**
 * A markdown table separator row: `|---|------|...|`, optionally with alignment
 * colons.
 *
 * Readers used to recognize this row with `line.includes('---')`, which also
 * matched any DATA row whose free text happened to contain three hyphens — a
 * URL slug such as `Senior-Engineer---Platform-Team`, or an em dash typed
 * as `---`. Matching the row's structure instead cannot false-positive that way.
 */
export const SEPARATOR_ROW_RE = /^\|(?:\s*:?-+:?\s*\|)+\s*$/;

/** @param {string} line @returns {boolean} whether the line is the `|---|` separator row. */
export function isSeparatorRow(line) {
  return typeof line === 'string' && SEPARATOR_ROW_RE.test(line);
}

/** The columns a row must label before it counts as the tracker header. */
const REQUIRED_HEADER_FIELDS = ['num', 'company', 'role', 'score', 'status'];

/**
 * The ONE definition of "this row is the tracker header", shared by
 * `isHeaderRow` and `detectColumns`.
 *
 * A row qualifies only by labelling the whole schema — every field in
 * REQUIRED_HEADER_FIELDS. One telltale cell is not enough: a company genuinely
 * named "Company", or a note consisting of that single word, would otherwise be
 * read as table furniture and skip row-format validation, which is the same
 * class of false positive this module exists to stop.
 *
 * Extracted rather than duplicated (PR #2267 review): the two callers had
 * drifted, and a header they disagree about is one that validation skips as
 * furniture while column detection cannot parse — silently falling back to the
 * fixed legacy layout.
 *
 * @param {string[]} cells - Lowercased, trimmed cells from `line.split('|')`.
 * @returns {Object<string,number>|null} Field → column index, or null.
 */
function headerSchemaMap(cells) {
  // The alias table is the whole contract — no literal `company`/`role`
  // pre-filter. There used to be one, which meant a FULLY localized header
  // (`| # | Fecha | Empresa | Puesto | … |`) never reached the aliases that
  // exist for exactly that case, and the tracker silently fell back to
  // LEGACY_COLMAP. On a plain 9-column table the fallback lines up and nothing
  // looks wrong; insert the Location column from #946's own use case and the
  // Score cell is read from Location instead (#2274).
  //
  // Requiring the full schema is what makes the pre-filter unnecessary: a data
  // row would have to carry five different header labels in five different
  // cells to qualify, which no real row does.
  const map = {};
  cells.forEach((c, i) => { if (HEADER_ALIASES[c] != null) map[HEADER_ALIASES[c]] = i; });
  return REQUIRED_HEADER_FIELDS.every(k => map[k] != null) ? map : null;
}

/**
 * Whether a table row is the tracker's header row.
 *
 * @param {string} line - One line from applications.md.
 * @returns {boolean}
 */
export function isHeaderRow(line) {
  if (typeof line !== 'string' || !line.startsWith('|')) return false;
  return headerSchemaMap(line.split('|').map(s => s.trim().toLowerCase().normalize('NFC'))) !== null;
}

/**
 * Given the two adjacent cells that carry score and status in EITHER order,
 * identify which is which by content. This lets HEADERLESS TSV ingestion
 * tolerate the two known column orders (legacy batch TSV writes
 * status-then-score; `applications.md` is score-then-status) instead of
 * trusting position.
 *
 * This discriminator is INCOMPLETE, and that is why headed additions exist
 * (#3517). The comment here used to claim "statuses never are" recognizable as
 * a score. That is false: `looksLikeScoreCell` accepts `—` and `-` as score
 * sentinels (#1799), and `normalize-statuses.mjs` accepts the same two glyphs
 * (plus empty) as a status meaning Discarded. So a discarded, never-scored row
 * carries `—` in BOTH cells and no content rule can order them. That row is
 * refused rather than guessed at — but refusing is still a failure to ingest,
 * so writers should emit a header row and let ingestion resolve by NAME
 * (`resolveTsvColumns`), which has no undecidable case at all.
 *
 * Returns null when the order is undecidable — neither cell, or BOTH cells, look
 * like a score — so callers can fail loudly rather than merge a silent swap.
 *
 * @param {string} a - first of the two cells
 * @param {string} b - second of the two cells
 * @returns {{score: string, status: string}|null}
 */
export function resolveScoreStatus(a, b) {
  const aScore = looksLikeScoreCell(a);
  const bScore = looksLikeScoreCell(b);
  if (aScore === bScore) return null; // ambiguous: neither, or both
  return aScore ? { score: a, status: b } : { score: b, status: a };
}

/**
 * The canonical fields a HEADED tracker addition must label before its header
 * is usable. Deliberately wider than REQUIRED_HEADER_FIELDS (which describes
 * `applications.md`, a file whose optional columns are the user's business):
 * an addition is machine-generated in one shot, every one of these has a
 * documented value, and a header that omits one is a broken emitter — better
 * caught at the header than silently merged as an empty cell.
 *
 * `notes`, `via`, `location` and `url` stay optional, matching the TSV contract
 * in AGENTS.md.
 */
export const TSV_REQUIRED_FIELDS = ['num', 'date', 'company', 'role', 'score', 'status', 'pdf', 'report'];

/**
 * The header line an in-repo TSV writer emits above its data row. Order is
 * arbitrary by construction — ingestion resolves by name — so this exists only
 * so the several writers cannot drift into slightly different LABEL spellings,
 * which is the one thing name resolution cannot absorb.
 */
export const TSV_ADDITION_HEADER = ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes'].join('\t');

/** Recognized labels a first row needs before it is READ as a header at all. */
const TSV_HEADER_MIN_LABELS = 3;

/**
 * Whether the first row of an addition file is meant to be a header row.
 *
 * Separate from "is this header VALID": a row that looks like a header but does
 * not resolve must be reported, not silently reinterpreted as data and merged
 * through the positional path — that would turn a typo'd label into exactly the
 * silent column swap headers exist to prevent.
 *
 * Two signals, both required: the first cell is not a tracker number (a data
 * row always leads with one), and at least three cells carry recognized column
 * labels. A data row would have to put three different header words in three
 * different cells to false-positive.
 *
 * @param {string[]} cells - Raw cells of the first row.
 * @returns {boolean}
 */
export function looksLikeTsvHeaderRow(cells) {
  if (!Array.isArray(cells) || cells.length < TSV_HEADER_MIN_LABELS) return false;
  if (/^\d+$/.test(String(cells[0] ?? '').trim())) return false;
  const recognized = new Set();
  for (const c of cells) {
    const key = HEADER_ALIASES[String(c ?? '').trim().toLowerCase().normalize('NFC')];
    if (key != null) recognized.add(key);
  }
  return recognized.size >= TSV_HEADER_MIN_LABELS;
}

/**
 * Resolve a tracker addition's header row to field name → column index, using
 * the same shared alias table as the markdown tracker (tracker-aliases.json),
 * so the two name-resolution surfaces cannot drift.
 *
 * Reports rather than throws: the caller owns the warning text and the
 * skip-this-file decision.
 *
 * @param {string[]} cells - Raw cells of the header row.
 * @returns {{map: Object<string,number>, missing: string[], duplicates: string[], unknown: string[]}}
 */
export function resolveTsvColumns(cells) {
  const map = {};
  const duplicates = [];
  const unknown = [];
  (cells || []).forEach((c, i) => {
    const label = String(c ?? '').trim();
    if (!label) return;
    const key = HEADER_ALIASES[label.toLowerCase().normalize('NFC')];
    if (key == null) { unknown.push(label); return; }
    // First occurrence wins for the map, but a repeat is still reported: two
    // columns claiming the same field is an emitter bug, and picking one of
    // them is the guess this whole path exists to avoid.
    if (map[key] != null) { duplicates.push(key); return; }
    map[key] = i;
  });
  const missing = TSV_REQUIRED_FIELDS.filter(k => map[k] == null);
  return { map, missing, duplicates, unknown };
}

// The dashboard also reads legacy rows with a leading pipe and tab-separated
// cells. Opt in only where readers/writers handle that format: other writers
// still rebuild pipe rows and must not silently start accepting tab rows. A tab
// inside a normal pipe table is ordinary whitespace, not a column delimiter.
export function trackerRowSeparator(line) {
  return line.includes('\t') && line.split('|').length <= 3 ? '\t' : '|';
}

/** Return raw cells in the same index space as line.split('|'). */
export function splitTrackerCells(line) {
  if (trackerRowSeparator(line) === '|') return line.split('|');
  const opening = line.indexOf('|');
  if (opening < 0) return line.split('|');
  const closing = line.trimEnd().endsWith('|') ? line.lastIndexOf('|') : -1;
  const body = line.slice(opening + 1, closing > opening ? closing : undefined);
  return [line.slice(0, opening), ...body.split('\t'), ...(closing > opening ? [line.slice(closing + 1)] : [])];
}

/**
 * Scan the table for a header row and build a field-name → column-index map.
 * Indexing matches `line.split('|')`. Returns null — caller should fall back to
 * LEGACY_COLMAP — unless the essential columns are all present, so a stray pipe
 * line can't yield a bogus mapping.
 *
 * @param {string[]} lines - All lines of applications.md.
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options] - Explicit legacy-layout support.
 * @returns {Object<string,number>|null}
 */
/**
 * The header of the tracker TABLE, not of a table that merely looks like one.
 *
 * `detectColumns` returns the first line whose labels resolve, which is enough
 * for a file that holds one table. A tracker file can hold more: a user pastes an
 * example above the real header, and that example then supplies the column map
 * for the rows below it - on a tracker whose header orders Status before Score,
 * a row is read with the two cells swapped, and a writer replaces the wrong one.
 *
 * A header counts here only when the line under it is the table's separator and
 * the first row under the separator parses with that map. A single-line array
 * (the unit-test shape) keeps the plain `detectColumns` behaviour.
 *
 * @param {string[]} lines - All lines of applications.md.
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options]
 * @returns {Object<string,number>|null}
 */
export function resolveTrackerTable(lines, options = {}) {
  return resolveTrackerHeaderTable(lines, options);
}

function resolveTrackerHeaderTable(lines, options = {}) {
  const { allowTabs = false, allowIndentation = false } = options;
  if (!Array.isArray(lines)) return null;
  if (lines.length < 2) {
    const map = detectColumns(lines, options);
    return map ? { map, rows: 0, headerIdx: 0, separatorIdx: -1 } : null;
  }
  // A file can hold more than one table. The tracker is the one with the most
  // rows; on a tie the later table wins, because an example sits above the real
  // header and never below it.
  let best = null;
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    if (!(allowIndentation ? line.trimStart() : line).startsWith('|')) continue;
    const cells = allowTabs ? splitTrackerCells(line) : line.split('|');
    const map = headerSchemaMap(cells.map((s) => s.trim().toLowerCase().normalize('NFC')));
    if (!map) continue;
    // The table's own separator sits directly under its header. Indentation is
    // stripped on its own flag, not on the tab flag: `allowIndentation` alone
    // describes a table indented as a block, and its separator carries the same
    // indentation as its header and rows.
    const sepLine = allowIndentation ? lines[i + 1].trimStart() : lines[i + 1];
    const separator = allowTabs ? splitTrackerCells(sepLine).join('|') : sepLine;
    if (!isSeparatorRow(separator)) continue;
    // Before the rows are parsed, not after: an unmapped column (`Contact`)
    // makes a row carry more cells than the map names, and the reader folds that
    // cell into the previous one only when it knows the header's width. Without
    // it the probe read `hello | 1 | Acme | ...` with the number folded into
    // Notes and Company shifted, and returned null for a row detectColumns reads
    // correctly (coderabbit Minor on #10426).
    COLMAP_WIDTH.set(map, cells.length - (line.trimEnd().endsWith('|') ? 2 : 1));
    let rows = 0;
    // Where the table stops. A caller that scans the file for rows has to stop
    // here: a second table below the tracker is not part of it, and a scan that
    // ran to the end of the file read an example pasted under the real table as
    // an application - and a merge kept the example, with its higher score, in
    // place of the live row it matched (coderabbit Major on #10432).
    let endIdx = i + 2;
    for (let j = i + 2; j < lines.length; j++) {
      const candidate = allowIndentation ? lines[j].trimStart() : lines[j];
      // A line that is not a table line ends the table.
      if (!candidate.startsWith('|')) break;
      const asPipe = allowTabs ? splitTrackerCells(candidate).join('|') : candidate;
      if (isSeparatorRow(asPipe)) { endIdx = j + 1; continue; }
      // A header with its own separator under it is the next table, not a row of
      // this one - but only when the line is not an application row itself. A
      // separator row pasted into the middle of the table (`row1, row2, SEP,
      // row3`) used to end the scan at row2, dropping it and everything after it
      // from every reader (coderabbit Minor on #10433).
      // "Parses as a row" is not the test: `parseTrackerRow` only wants a number
      // cell `parseInt` accepts, so a header that starts with digits -
      // `| 2026 | Jan | Feb | ... |`, `| 2026 target | Date | Company | ... |` -
      // parses too, and an adjacent numeric table was then read as part of the
      // tracker: its rows counted as applications and its cells rewritten by the
      // report-link repair (coderabbit Minor on #10426 and #10434, Major on
      // #10433). `isApplicationRow` asks for the evidence a row carries and a
      // header does not.
      if (headerWithSeparatorAt(lines, j, options) && !isApplicationRow(lines[j], map, options)) break;
      // A row that cannot be read is skipped, not treated as the end: one
      // incomplete row (`| 8 | incomplete |`) between two applications must not
      // hide the applications after it from the readers that slice by this
      // boundary (coderabbit Major on #10434).
      if (parseTrackerRow(lines[j], map, options) !== null) rows++;
      endIdx = j + 1;
    }
    // Which table is the tracker. A pasted example is an indented block, so an
    // indented table never displaces one that is not: the tools in this repo
    // write the tracker flush left, and a one-row tracker followed by a
    // three-row indented example resolved to the example, whose rows were then
    // counted as applications and merged as if they were (coderabbit Major on
    // #10426 and #10434). Within the same indentation class the table with more
    // rows wins, and the later one wins a tie, because an example sits above the
    // real header and never below it.
    // An empty table is a candidate too. The guard that skipped a table with no
    // rows dropped an empty flush-left tracker before the indentation rule could
    // apply, so a populated indented example was selected in its place and the
    // readers reported the example's rows as applications (coderabbit Minor on
    // #10434). Within a class more rows still wins, so an empty table cannot
    // displace a populated one of the same shape.
    //
    // A tab-separated table never displaces a pipe one either. The tracker is
    // written with pipes; a complete TSV table pasted above it is an example, and
    // on row count alone it won - three example rows beat two live ones, and
    // dedup then merged inside the example while the live duplicates went
    // unprocessed (coderabbit Major on #10432). Layout ranks below row count
    // only when there is no pipe table to prefer: a tracker written in tabs with
    // nothing else in the file is still the tracker.
    const indented = line !== line.trimStart();
    // The separator the row actually parses with, not the presence of a tab: a
    // pipe header with tab padding (`|\tDate |`) is a pipe row, and ranking it as
    // a tab table let a one-row example displace the two-row tracker (coderabbit
    // on #10426).
    const rank = (indented ? 2 : 0) + (trackerRowSeparator(line) === '\t' ? 1 : 0);
    const better = !best
      || (best.rank === rank ? rows >= best.rows : rank < best.rank);
    if (better) {
      best = { map, rows, headerIdx: i, separatorIdx: i + 1, endIdx, indented, rank };
    }
  }
  return best;
}

/**
 * The lines that hold the tracker's rows, and nothing else.
 *
 * A reader that loops over every line of the file counts a second table pasted
 * below the tracker - an example the user added under the real one - as more
 * applications: one real application scored 4.0/5 was reported with an average of
 * 7.0 and a top score of 9.9 taken from the example (coderabbit Minor on #10434).
 * With no table to resolve, every line is a candidate, and the caller's legacy map
 * reads what it always read.
 *
 * @param {string[]} lines
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options]
 * @returns {string[]}
 */
export function trackerRowLines(lines, options = {}) {
  if (!Array.isArray(lines)) return [];
  const table = resolveTrackerTable(lines, options);
  if (!table || table.separatorIdx < 0) return lines;
  // A selected table with no rows has no rows: falling back to every line here
  // would hand the caller the example table below an empty tracker as if its
  // rows were applications of the tracker (coderabbit Minor on #10434).
  if (table.endIdx <= table.separatorIdx + 1) return [];
  return lines.slice(table.separatorIdx + 1, table.endIdx);
}

// headerWithSeparatorAt reports whether lines[index] is a table header with its
// own separator directly under it, which is where the next table starts.
//
// The boundary is structural, not a second look at the tracker's own labels: a
// separator row can only sit under a header, so a table line followed by one
// starts another table whatever its header says. Requiring the labels to resolve
// meant an example table whose header renamed a column (`Example rating` for
// `Score`) was not a boundary at all, and its rows were read as applications of
// the tracker above it: on a tracker holding one live row and an example row
// scored 9.9/5, the scan returned both and dedup kept the example
// (coderabbit Major on #10432).
// DATE_EVIDENCE_RE matches a date cell in any of the forms a tracker is written
// in - `2026-07-15`, `15/07/2026`, `Jul 15, 2026` - and not a label: `Q1`, `Jan`
// and `Date` carry no date at all. Only ISO was accepted at first, so a tracker
// dated `15/07/2026` whose row was followed by a stray separator read that row as
// the next table's header and stopped resolving altogether (maintainer review on
// #10433).
// A bare year is not a date: `2026` in a header cell said the line was dated, so
// a pasted table's header counted as a row (maintainer review on #10426). The
// named forms are dates and were missing, so `Jul 15, 2026` read as a header.
const MONTH_NAME = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const DATE_EVIDENCE_RE = new RegExp(
  '\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}'
  + '|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}'
  + `|\\b${MONTH_NAME}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`
  + `|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_NAME},?\\s+\\d{4}\\b`,
  'i',
);
// The column values a header may carry. Only used to ask whether *every* cell
// after the number is a label: a pasted header fills its row with them
// (`| 1000 | Jan | Feb | ... |`), while a real sparse row leaves placeholders
// (`| 1000 | MarshMcLennan | Junior | - | - | x | - | - |`) and names.
// Month names are exact here: MONTH_NAME allows any suffix for date parsing,
// which made `MarshMcLennan` and `Marketing` month labels and swallowed a real
// sparse row (coderabbit on #10433 and #10434).
const MONTH_LABEL = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?'
  + '|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
// A score as the tracker writes one: `4.2/5`, `**4.2/5**`, `4,2/5`, `0/5`, or a
// bare `85`. Words around a number are not a score. A note in brackets may sit
// after the number (`4.2 (strong fit)`) or between it and the denominator
// (`4.2 (strong fit)/5`), which the evaluator writes and `parseScore` reads
// (coderabbit on #10434).
const SCORE_SHAPE_RE = /^\d+(?:[.,]\d+)?\s*(?:\([^)]*\))?\s*(?:\/\s*\d+)?\s*(?:\([^)]*\))?$/;
// isScoreCell reports whether a cell holds a score the tracker would read: the
// bold markers come off first, so `**4.2** (strong match)` counts as well as
// `**4.2/5**` and `4.2 (strong fit)` (coderabbit on #10434).
// The emphasis markers come off first, so `*4.2/5*` (italic), `**4.2/5**` (bold)
// and `***4.2/5***` (both) all count (coderabbit on #10426, #10433 and #10434).
const isScoreCell = (value) => SCORE_SHAPE_RE.test(
  foldScoreText(String(value ?? '')).replace(/[*_]/g, '').trim(),
);

// The column names a header carries, without the numeric alternatives: used to
// tell a header's own link (`[Report](docs.md)`) from a report link.
const HEADER_WORD_RE = new RegExp(
  '^(?:#|no[.]?|date|company|role|title|score|status|pdf|report|notes?|url|link'
  + '|q[1-4](?:\\s+\\d{4})?|fy\\s*\\d{4})[.]?$',
  'i',
);
const HEADER_LABEL_RE = new RegExp(
  '^(?:#|no[.]?|date|company|role|title|score|status|pdf|report|notes?|url|link'
  + '|q[1-4](?:\\s+\\d{4})?|fy\\s*\\d{4}|\\d{4}'
  + `|${MONTH_LABEL})[.]?$`,
  'i',
);
// readsAsPastedHeader decides, for a row whose table has no Date column, whether
// the line is the header of a table pasted under the tracker. There is no date
// to ask, so the number and the rest of the row answer together:
//
//   - a numeric score makes it a row, whatever its number is, so a tracker that
//     has run long enough to reach a year-shaped number keeps its row
//     (coderabbit on #10426 and #10433);
//   - a number in the year range makes it a header: `| 2026 | FY 2026 |`,
//     `| 2026 | Salary | Bonus |` and `| 2026 | Jan | ... |` are all headers,
//     and no list of labels can name every one of them (maintainer review on
//     #10426, coderabbit on #10432, #10433 and #10434);
//   - otherwise a row whose every cell after the number is a label is a header
//     too, which is the `| 1000 | Jan | Feb | ... |` shape: a real row that
//     sparse carries placeholders, not a label in every column (coderabbit on
//     #10433).
function readsAsPastedHeader(cells, map, num) {
  const cell = (key) => (map[key] != null ? String(cells[map[key]] ?? '').trim() : '');
  // Every cell after the number a label: a pasted header fills its row with
  // them, so this comes before the score shortcut - `| 2024 | Jan | Feb | 2026 |
  // ... |` has a bare number in the score column and would otherwise pass as a
  // row (coderabbit on #10432).
  // Emphasis comes off first: a header someone bolded (`| 2026 | **Jan** | ... |`)
  // is still a header (coderabbit on #10432).
  const labelOf = (index) => String(cells[index] ?? '').trim().replace(/[*_]/g, '');
  const allLabels = Object.values(map)
    .filter((index) => index !== map.num)
    .every((index) => HEADER_LABEL_RE.test(labelOf(index)));
  if (allLabels) return true;
  // A score-shaped cell makes it a row, whatever its number says. The shape is
  // what counts, not the number: `parseScore` digs a number out of any text, so
  // `Salary 2026` read as a score of 2026 and a header carrying it counted as an
  // application, while a real `0/5` read as no score at all (coderabbit on
  // #10426, #10433 and #10434).
  // The score is folded first, so a fullwidth `４.２/５` is a score too, and a
  // trailing note in brackets (`4.2 (strong fit)`) does not hide it (coderabbit
  // on #10426, #10433 and #10434).
  if (isScoreCell(cell('score'))) return false;
  // A report or posting link is what a real row carries and a header does not, so
  // an unscored row numbered in the year range stays a row (coderabbit on
  // #10434).
  //
  // The Status cell is deliberately not evidence. A word there is the one thing a
  // pasted header and a real row share: `| 2026 | Jan | Feb | 2026 | Salary | ... |`
  // is a header, and treating any unfamiliar word as a status let it through
  // (coderabbit on #10432, #10433 and #10434). Every case that needed a status
  // here also carried a link, so the link decides and the class of findings goes
  // away with the branch.
  // A link in the Report column is row evidence only when it is a report link. A
  // header can carry a link of its own - `[Report](docs.md)` - and that is still a
  // header (coderabbit on #10432).
  const linkIsRowEvidence = ['report', 'url'].some((key) => {
    // Emphasis comes off first: a bolded link is still a link, and a header does
    // not carry one that points into reports/ (coderabbit on #10433).
    const value = cell(key).replace(/[*_]/g, '');
    const link = value.match(/\[([^\]]*)\]\(\s*([^)\s]*)/);
    if (!link) return /(?:https?:)?\/\//.test(value);
    // A report file is row evidence whatever its label says - a user may write
    // `[Report](reports/009-x.md)`. A header's own link (`[Report](docs.md)`) is
    // not, which is what the label test is for. The path has to start at the
    // reports/ directory: `/reports\//` also matched `docs/annual-reports/` and
    // `docs/reports/guide.md`, so a pasted header carrying either kept the table
    // alive and the example rows under it were read as applications.
    if (/^(?:\.\/|(?:\.\.\/)+)?reports\//i.test(link[2])) return true;
    return !HEADER_WORD_RE.test(link[1].trim());
  });
  if (linkIsRowEvidence) return false;
  // A number in the year range is a year.
  return /^(?:19|20|21)\d{2}$/.test(num);
}

// isApplicationRow reports whether a line is one of the tracker's own rows rather
// than the header of a table pasted under it. A row carries a plain integer in
// the row-number cell and, when the layout has a date column, a calendar date in
// it; a header cell says `2026 target`, `Q1` or `Jan`, and none of those is a
// date. An empty date still counts as a row, so an application someone left
// undated is not mistaken for a header.
function isApplicationRow(line, map, options = {}) {
  if (parseTrackerRow(line, map, options) === null) return false;
  const layout = trackerRowCells(line, map, options);
  if (!layout) return false;
  const num = String(layout.cells[map.num] ?? '').trim();
  if (!/^\d+$/.test(num)) return false;
  if (map.date != null) {
    const date = String(layout.cells[map.date] ?? '').trim();
    if (date !== '' && !DATE_EVIDENCE_RE.test(date)) return false;
  } else if (readsAsPastedHeader(layout.cells, map, num)) {
    // No date column to ask, so the number cell is the evidence: a header that
    // starts with a year is a header, not an application numbered 2026
    // (maintainer review on #10426).
    //
    // Only the year range counts. Rejecting every four-digit number dropped a
    // real #1000 and every row after it (coderabbit on #10434), and reading the
    // cells after the number instead just moved the guess: `| 2026 | Jan | Feb |
    // ... |`, `| 2026 | Salary | Bonus |` and `| 2026 | Year 2026 |` are all
    // headers, and no list of labels can name every one of them, while a sparse
    // real row `| 1000 | MarshMcLennan | Junior | ... |` reads exactly like one.
    // A row number in the year range is the shape this gives up, and it is the
    // one the maintainer asked to give up.
    return false;
  }
  return true;
}

function headerWithSeparatorAt(lines, index, options = {}) {
  const { allowTabs = false, allowIndentation = false } = options;
  if (index + 1 >= lines.length) return false;
  const line = lines[index];
  const headerLine = allowIndentation ? line.trimStart() : line;
  if (!headerLine.startsWith('|')) return false;
  const sepLine = allowIndentation ? lines[index + 1].trimStart() : lines[index + 1];
  const separator = allowTabs ? splitTrackerCells(sepLine).join('|') : sepLine;
  return isSeparatorRow(separator);
}

/**
 * The tracker's own column map. See resolveTrackerTable for the row boundary.
 *
 * @param {string[]} lines
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options]
 * @returns {Object<string,number>|null}
 */
export function resolveTrackerHeader(lines, options = {}) {
  const table = resolveTrackerTable(lines, options);
  return table ? table.map : null;
}

export function detectColumns(lines, { allowTabs = false, allowIndentation = false } = {}) {
  for (const line of lines) {
    if (!(allowIndentation ? line.trimStart() : line).startsWith('|')) continue;
    const cells = allowTabs ? splitTrackerCells(line) : line.split('|');
    const map = headerSchemaMap(cells.map(s => s.trim().toLowerCase().normalize('NFC')));
    if (map) {
      // Real cell count, not the map's highest index: an unmapped trailing
      // column is still a column of the file.
      COLMAP_WIDTH.set(map, cells.length - (line.trimEnd().endsWith('|') ? 2 : 1));
      return map;
    }
  }
  return null;
}

/**
 * Convenience: detect the header layout, falling back to the legacy fixed one.
 * @param {string[]} lines
 * @param {{allowTabs?: boolean, allowIndentation?: boolean, allowLegacyHeader?: boolean}} [options]
 * @returns {Object<string,number>}
 */
export function resolveColumns(lines, options) {
  // When the file holds a real table, its header decides the columns. Detecting
  // the first line whose labels resolve let an indented or tab-separated example
  // above the tracker supply the map, and a tracker that orders Status before
  // Score was then read with the two cells swapped (coderabbit on #10434).
  const table = resolveTrackerTable(lines, options ?? {});
  if (table?.map) return table.map;
  const map = detectColumns(lines, options);
  if (map) return map;
  if (options?.allowLegacyHeader) {
    // Prefer a normal header. Only trust an indented or tab-separated
    // alternative directly above the separator and first writable pipe row.
    // A sample elsewhere in a headerless file must not reorder its columns.
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('|')) continue;
      if (i >= 2 && isSeparatorRow(splitTrackerCells(lines[i - 1]).join('|').trimStart())) {
        const header = detectColumns([lines[i - 2]], { allowIndentation: true, allowTabs: true });
        // Validated with the same layout options the caller opted into: without
        // them a tab row parsed as null and the legacy map was returned, which
        // read the score as the status (coderabbit on #10434).
        if (header && parseTrackerRow(lines[i], header, { allowTabs: true, allowIndentation: true })?.num > 0) return header;
      }
      if (parseTrackerRow(lines[i])?.num > 0) break;
    }
  }
  return LEGACY_COLMAP;
}

/**
 * Parse one markdown table row into a tracker object using a column map.
 *
 * Header and separator rows (non-numeric `num` cell) and malformed rows return
 * null. The raw line is preserved so callers can locate/replace the exact line.
 *
 * @param {string} line - One line from applications.md.
 * @param {Object<string,number>} [colmap] - From resolveColumns(); defaults to legacy.
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options] - Opt in only when writes preserve this layout.
 * @returns {object|null} `{num,date,company,role,score,status,pdf,report,notes,url,location?,via?,raw}`.
 */
// The physical width of the header a column map came from. `parseTrackerRow`
// needs it to tell a row with a stray pipe from a row that is simply wider than
// the map: a layout whose last column is one no field claims (a user's own
// `| Contact |`) leaves that column out of the map, so the map's highest index
// is one short of the file's real width, and folding on it would swallow the
// user's column into Notes. A WeakMap keeps the map's own shape unchanged -
// every caller does `Math.max(...Object.values(colmap))` on it.
const COLMAP_WIDTH = new WeakMap();

/**
 * The cells of one tracker row, in the column map's own index space.
 *
 * The width guard and the stray-pipe fold live here so a writer can index the
 * same cells the reader did: a raw `line.split('|')` puts a pipe typed into
 * Notes into the column to its right, which is how a write landed on the wrong
 * cell (coderabbit on #10426). `closed` records whether the row ends with a
 * pipe, which decides whether its last part is a cell or the padding after it.
 *
 * @param {string} line - One line from applications.md.
 * @param {Object<string,number>} [colmap] - From resolveColumns(); defaults to legacy.
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options]
 * @returns {{cells: string[], closed: boolean}|null} null when the row is not a
 *   complete row in this layout, exactly as parseTrackerRow rejects it.
 */
export function trackerRowCells(line, colmap = LEGACY_COLMAP, { allowTabs = false, allowIndentation = false } = {}) {
  if (typeof line !== 'string' || !(allowIndentation ? line.trimStart() : line).startsWith('|')) return null;
  const closed = line.trimEnd().endsWith('|');
  const parts = (allowTabs ? splitTrackerCells(line) : line.split('|')).map(s => s.trim());
  // Dynamic width guard: a complete row splits into leading '' + one cell per
  // column (+ trailing '' when the row ends with a pipe). Anything shorter is
  // missing a cell, and a missing INTERIOR cell shifts every later column one
  // left while the trailing empty cell keeps the count plausible - so require
  // the full width rather than mere coverage of the highest mapped index.
  // Hand-edited rows without the trailing pipe are one part narrower but
  // still complete.
  const width = Math.max(...Object.values(colmap)) + (closed ? 2 : 1);
  if (parts.length < width) return null;
  // A pipe typed into a free-text cell splits it into extra cells, and every
  // column to its right moves one place: `asked about C|C++` in Notes left the
  // URL cell holding `C++`, which `extractCellUrl` then reads as no URL at all.
  // Notes is the column users type prose into, so the extra cells fold back
  // there and the columns the layout declares to its right keep their own
  // values. Same repair tracker.mjs's own parser makes (#9704); this is the
  // shared reader, so every script that goes through it sees the same row.
  let cells = parts;
  const notesAt = colmap.notes;
  // The file's own column count when the map came from a header; the map's
  // highest index only when it did not (the legacy layout, a bare colmap).
  const physical = COLMAP_WIDTH.get(colmap) ?? Math.max(...Object.values(colmap));
  const expected = physical + (closed ? 2 : 1);
  // spans[i] is the range of raw parts that became cell i, so a writer can
  // replace one cell in the RAW text and leave every other byte alone.
  let spans = parts.map((_, i) => [i, i + 1]);
  if (notesAt != null && parts.length > expected) {
    const trailing = physical - notesAt;
    const tailStart = parts.length - (closed ? 1 : 0) - trailing;
    if (trailing >= 0 && tailStart > notesAt) {
      cells = [
        ...parts.slice(0, notesAt),
        parts.slice(notesAt, tailStart).join(' | '),
        ...parts.slice(tailStart),
      ];
      spans = [
        ...parts.slice(0, notesAt).map((_, i) => [i, i + 1]),
        [notesAt, tailStart],
        ...parts.slice(tailStart).map((_, i) => [tailStart + i, tailStart + i + 1]),
      ];
    }
  }
  return { cells, closed, spans };
}

/**
 * Replace one cell of a tracker row and leave every other byte of the line as
 * it was.
 *
 * The cell index is the reader's (`trackerRowCells`), so a pipe folded into
 * Notes is replaced as the whole Notes cell rather than the fragment to the
 * right of the pipe. Everything the rebuild does not have to touch is copied
 * from the raw line: the indentation before the opening pipe, the padding
 * inside the other cells, the row's own separator and its closing-pipe style.
 *
 * @param {string} line - The row to rewrite.
 * @param {Object<string,number>} colmap - From resolveColumns().
 * @param {number} index - Cell index, in the reader's index space.
 * @param {string} value - New cell text, untrimmed as given.
 * @param {{allowTabs?: boolean, allowIndentation?: boolean}} [options]
 * @returns {string|null} The rewritten line, or null when the row cannot be read
 *   in this layout (the caller must then leave it alone).
 */
export function replaceTrackerCell(line, colmap, index, value, options = {}) {
  const layout = trackerRowCells(line, colmap, options);
  if (!layout || !layout.spans[index]) return null;
  const cr = line.endsWith('\r') ? '\r' : '';
  const body = cr ? line.slice(0, -1) : line;
  const separator = options.allowTabs && trackerRowSeparator(body) === '\t' ? '\t' : '|';
  const raw = options.allowTabs ? splitTrackerCells(body) : body.split('|');
  const [start, end] = layout.spans[index];
  const closed = body.trimEnd().endsWith('|');
  // Keep the cell's own padding: the raw cell that was there had it, and the
  // table's alignment lives in those spaces.
  let lead = (raw[start] ?? '').match(/^\s*/)[0];
  let trail = (raw[end - 1] ?? '').match(/\s*$/)[0];
  // One whitespace-only cell matches the same spaces twice, so `|   |` became
  // `|   X   |`: the cell grew by its own padding on every writer pass. The two
  // runs are made disjoint and the cell keeps its width where the value fits.
  if (start === end - 1 && lead.length + trail.length > (raw[start] ?? '').length) {
    const slack = Math.max(0, (raw[start] ?? '').length - String(value).length);
    lead = ' '.repeat(Math.ceil(slack / 2));
    trail = ' '.repeat(Math.floor(slack / 2));
  }
  const parts = [...raw.slice(0, start), `${lead}${value}${trail}`, ...raw.slice(end)];
  const prefix = parts[0];
  const after = closed ? parts[parts.length - 1] : '';
  const cells = closed ? parts.slice(1, -1) : parts.slice(1);
  return `${prefix}|${cells.join(separator)}${closed ? `|${after}` : ''}${cr}`;
}

/**
 * Rebuild a tracker row from `trackerRowCells` output, in the layout the line
 * already used.
 *
 * The separator comes from the row itself, so a tab-separated row stays one, and
 * the closing pipe is kept or left out as the row had it: adding one to an
 * unclosed tab row shifts what `trackerRowSeparator` sees once the row carries
 * a pipe of its own, and the next read rejects it (codex P2 on #10426).
 *
 * @param {string[]} cells - Cells from trackerRowCells, leading '' included.
 * @param {string} line - The row being replaced, for its separator and closing pipe.
 * @returns {string}
 */

export function parseTrackerRow(line, colmap = LEGACY_COLMAP, options = {}) {
  const layout = trackerRowCells(line, colmap, options);
  if (!layout) return null;
  const { cells } = layout;
  // Read the number from the folded cells: a layout that puts Notes left of
  // the number is legal, and there the fold rewrites the cells the number
  // sits in - a number read from the pre-fold split is the note's tail
  // (#9718 review).
  const num = parseInt(cells[colmap.num], 10);
  if (isNaN(num)) return null;
  const at = (k) => (colmap[k] != null ? (cells[colmap[k]] ?? '') : '');
  const row = {
    num,
    date: at('date'),
    company: at('company'),
    role: at('role'),
    score: at('score'),
    status: at('status'),
    pdf: at('pdf'),
    report: at('report'),
    notes: at('notes'),
    // The posting URL, always the HREF rather than the raw cell (#3516): the
    // cell is written as a markdown link, and `normalizeUrl('[l](u)')` returns
    // '' — which every consumer reads as "this row has no URL", not as a parse
    // failure. Always present (''), never conditional on the column existing,
    // so `row.url` means the same thing on every tracker layout.
    url: extractCellUrl(at('url')),
    raw: line,
  };
  if (colmap.location != null) row.location = at('location');
  if (colmap.via != null) row.via = at('via');
  // No `row.url = at('url')` here. `url` is set above, always the HREF, and
  // scan.mjs's same-title requisition dedup (#4267) reads it off this row:
  // re-assigning the raw cell hands it `[label](href)`, from which no
  // requisition id can be extracted, so two distinct openings read as one.
  return row;
}

/**
 * Hash of every parsed cell of a tracker row except Status.
 *
 * A reviewer that shows a row, asks a human, and then hands the write to
 * set-status.mjs (`--expect-row`) needs to know the row it writes is still the
 * one that was shown. Status is left out because it has its own guard
 * (`--expect-status`), and `raw` because it repeats the status cell.
 *
 * @param {object} row - parseTrackerRow output (extra keys such as lineIdx are ignored).
 * @returns {string} Lowercase SHA-256 hex digest.
 */
export function trackerRowIdentity(row) {
  const cells = ['num', 'date', 'company', 'role', 'score', 'pdf', 'report', 'notes', 'url', 'location', 'via']
    .map(key => [key, row[key] ?? null]);
  return createHash('sha256').update(JSON.stringify(cells), 'utf8').digest('hex');
}

// Matches the req/job-number labels actually seen in this tracker's free-text
// Notes column: `R_1488728`, `Req PRACT011038`, `Req #1311`, `REQ-2026-32061`,
// `Job 202606-116491`, `Job ID 65136`, `Posting ID 5340`, `JR00124259`,
// `Ref R2857957`. The label is required so we don't grab an unrelated number
// (a salary figure, a date fragment) — only text explicitly tagged as a
// req/job/posting/reference id counts.
//
// One id-parameter name may sit between the label and the id (`job id gh_jid
// 1234567`, where `gh_jid` is the Greenhouse parameter the id came from). The id
// must contain a digit, so without this skip the parameter name ended the match
// and the row lost its req id. Only named id parameters are skipped, never any
// snake_case word: `job posted_at 2026-10-01` must not read the date as an id,
// since two rows with different dates would then block a legitimate merge.
//
// The label may also be spelled out with "ID", "Number" or "No." (`Req ID: 1311`,
// `Requisition Number 1311`, `Req No. 1311`). Two limits keep other text as it was:
// - "no" is also a word, so it counts only with a `.`, `:` or `#` after it, and
//   nothing but whitespace may sit between it and the label. Otherwise
//   `Posting: no H1B sponsorship` would read H1B as an id.
// - An id that starts with a label of its own is left to that label:
//   `Req ID: JR25919` reads 25919, the same as a bare `JR25919`.
export const REQ_NUMBER_RE = /\b(?:job\s*id|posting\s*id|(?:requisition|req|job|posting|ref(?:erence)?)\s*(?:(?:id|number)(?=[\s:#])|no(?:\.|(?=\s*[:#])))(?![\s:#_-]*(?:req|jr|job|posting|ref|r_))|requisition|req|jr|job|posting|ref(?:erence)?|r_)(?:[\s:#-]+(?:gh_jid|(?:job|req|requisition|posting)_id)(?=[\s:#-]))?[\s:#_-]*([a-z][a-z0-9-]*\d[a-z0-9-]*|\d[a-z0-9-]*)\b/i;

// Every match in turn, so a date or a count behind one label does not hide a
// real id behind a later one (`Posting 3 days old, req JR-10423`).
const REQ_NUMBER_RE_ALL = new RegExp(REQ_NUMBER_RE.source, 'gi');
const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// A hyphen can join the two: "3-days old". A segment with a digit after the word
// makes it part of an id ("123-DAYS-456").
const COUNT_NOUN_RE = /^(?:\s+|-)(?:days?|weeks?|months?|years?|hours?|rounds?|interviews?|contacts?)(?!\w|-[a-z0-9-]*\d)|^(?:\s+|-)of\b/i;
// A label that already says the number is an id: `Job ID`, `Requisition Number`,
// `Req No.`, `Req #`, a named id parameter (`gh_jid`, `job_id`), or an id with a
// prefix of its own (`JR`, `R_`). A count noun after such a number is the next
// word of the note (`R_1494379 interviews scheduled`), not what it counts.
// "No." can be glued to its label (`ReqNo. 1311`).
const EXPLICIT_ID_LABEL_RE = /id\b|number\b|no\s*[.:#]|#|^(?:jr|r_)/i;
// The same label ahead of an id that carries one of its own: the match for
// "Req ID: REQ-1311" starts at "REQ", so "Req ID:" is left in the text before it.
const OUTER_ID_LABEL_RE = /\b(?:requisition|req|job|posting|ref(?:erence)?)\s*(?:id|number|no(?=\s*[.:#]))[\s.:#_-]{0,10}$/i;

/**
 * Extract a req/job/posting number from a tracker Notes cell, if present.
 *
 * Tier-3 duplicate detection (company + fuzzy role match) has no awareness of
 * req numbers on its own, which lets two distinct postings at the same company
 * with similarly-worded titles collapse into one row (#1524 — e.g. two TD Bank
 * L&D postings distinguished only by `R_1494379` vs `R_1488728`). This helper
 * pulls out that number so the caller can treat a confirmed mismatch as proof
 * the rows are NOT duplicates, without touching cases where no number is
 * present on either side. Shared by merge-tracker.mjs (tracker merge) and
 * scan.mjs (company+role scan dedupe).
 *
 * @param {string} notes - Raw Notes cell from a tracker row or TSV addition.
 * @returns {string|null} Uppercased req/job number, or null when none is found.
 */
export function extractReqNumber(notes) {
  if (!notes) return null;
  const text = String(notes);
  for (const m of text.matchAll(REQ_NUMBER_RE_ALL)) {
    const label = m[0].slice(0, m[0].length - m[1].length).trim();
    const outer = OUTER_ID_LABEL_RE.exec(text.slice(Math.max(0, m.index - 40), m.index))?.[0].trim() ?? '';
    if (!isDateOrCount(m[1], text.slice(m.index + m[0].length), outer || label)) return m[1].toUpperCase();
  }
  return null;
}

/**
 * Whether what REQ_NUMBER_RE read as an id is a date (`Posting 2026-11-30`) or
 * a count (`Posting 3 days old`, `job 2 of 3`). Two notes written on two days
 * would otherwise carry two "ids" and keep one opening's rows apart.
 * A count is read only behind a bare label (`Posting`, `Req`, `Ref`): behind
 * an explicit id label the number stays the id.
 * @param {string} id - the captured id.
 * @param {string} after - the text that follows it.
 * @param {string} label - the matched text ahead of the id.
 */
function isDateOrCount(id, after, label) {
  if (CALENDAR_DATE_RE.test(id)) return true;
  if (EXPLICIT_ID_LABEL_RE.test(label)) return false;
  const digits = /^\d+/.exec(id)?.[0];
  return Boolean(digits) && COUNT_NOUN_RE.test(id.slice(digits.length) + after);
}

const POSTING_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Six digits or more, with an optional short label (`JR-024565`, `R100688`).
// Shorter runs are usually ZIP codes, years or site numbers.
const LONG_NUMBER_RE = /(?<![a-z0-9])(?:jr|req|r)?[-_]?(\d{6,})(?![a-z0-9])/gi;
// Query params that name a posting. Any other value (a feed, a client, a
// location) can repeat on every posting of one employer.
const POSTING_PARAM_RE = /^(?:(?:gh|ashby)_jid|jid|id|(?:job|req|requisition|posting|opportunity)_?id)$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The posting IDs a URL carries in its path and its posting params. */
function urlPostingIds(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return new Set();
  }
  const texts = [parsed.pathname];
  for (const [key, value] of parsed.searchParams) if (POSTING_PARAM_RE.test(key)) texts.push(value);
  const ids = new Set();
  for (const text of texts) {
    for (const [uuid] of text.matchAll(POSTING_UUID_RE)) ids.add(uuid.toLowerCase());
    for (const [, number] of text.replace(POSTING_UUID_RE, ' ').matchAll(LONG_NUMBER_RE)) ids.add(number);
  }
  return ids;
}

/** The req ID in Notes without its label, or null when it is too weak to compare. */
function notesReqId(notes) {
  const id = extractReqNumber(notes)?.replace(/^(?:JR|REQ|R)[-_]?(?=\d)/, '');
  return id && !ISO_DATE_RE.test(id) && (id.match(/\d/g) ?? []).length >= 4 ? id : null;
}

/**
 * The job ID both postings carry, or null.
 *
 * One employer opening is often published at two employer-controlled URLs, for
 * example an ATS board and the company's own careers site. merge-tracker.mjs
 * reads two different employer URLs as two postings, so such a pair stays on
 * two rows. The shared ID is a hint for a warning, never proof enough to merge.
 *
 * Req IDs in Notes decide when both sides have one. Otherwise the URLs do. Two
 * URLs that each also carry an ID the other lacks are two postings: what they
 * share is then a board or tenant ID.
 *
 * @param {{url?: string, notes?: string}} a
 * @param {{url?: string, notes?: string}} b
 * @returns {string|null}
 */
export function sharedPostingId(a, b) {
  const reqA = notesReqId(a.notes);
  const reqB = notesReqId(b.notes);
  if (reqA && reqB) return reqA === reqB ? reqA : null;

  const idsA = urlPostingIds(a.url);
  const idsB = urlPostingIds(b.url);
  const shared = [...idsA].filter((id) => idsB.has(id));
  if (shared.length === 0) return null;
  return shared.length === idsA.size || shared.length === idsB.size ? shared[0] : null;
}

/**
 * The destination of one markdown link, given everything between `](` and the
 * matching `)`.
 *
 * Deliberately not a `\(([^)]+)\)` one-liner: a destination may be wrapped in
 * angle brackets, may contain balanced parentheses, and may escape either.
 * Getting that wrong truncates the destination — and for the URL cell a
 * truncated href is worse than none at all, because normalizeUrl() still parses
 * it and it becomes a WRONG dedup key rather than an absent one.
 *
 * @param {string} raw - Text after `](`, up to the closing paren.
 * @returns {string|null} The destination, or null when there is none.
 */
function markdownLinkDestination(raw) {
  const value = String(raw).trimStart();
  if (value.startsWith('<')) {
    for (let i = 1; i < value.length; i++) {
      if (value[i] === '\\') {
        i++;
      } else if (value[i] === '>') {
        return value.slice(1, i).replace(/\\([\\()<> ])/g, '$1');
      }
    }
    return null;
  }

  let depth = 0;
  let end = value.length;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\') {
      i++;
      continue;
    }
    if (value[i] === '(') depth++;
    else if (value[i] === ')' && depth > 0) depth--;
    else if (/\s/.test(value[i]) && depth === 0) {
      end = i;
      break;
    }
  }
  const destination = value.slice(0, end).trim();
  return destination ? destination.replace(/\\([\\()<> ])/g, '$1') : null;
}

/**
 * Every markdown link in a string, as `{label, target}` in encounter order.
 *
 * Shared by the two tracker cells that carry links — `Report`
 * (`[61](../reports/061-….md)`) and `URL` (`[ashby](https://…)`, #3516) — so
 * the strict destination handling above can never be half-applied to one of
 * them. Every script that reads a link out of either cell goes through here
 * (or through firstLinkTarget / soleMarkdownLink below): a private
 * `\]\(([^)]+)\)` copy cut a report named `001-acme-(berlin)-….md` short at
 * the first `)`, so set-status --report-link refused the row and
 * verify-pipeline called a present report missing (#5482).
 *
 * @param {string} value - A raw tracker cell.
 * @returns {{label: string, target: string}[]}
 */
export function parseMarkdownLinks(value) {
  return scanMarkdownLinks(value).map(({ label, target }) => ({ label, target }));
}

/**
 * The destination of the first markdown link in a cell, or null when the cell
 * holds none.
 *
 * @param {string} value - A raw tracker cell.
 * @returns {string|null}
 */
export function firstLinkTarget(value) {
  return scanMarkdownLinks(String(value ?? ''))[0]?.target ?? null;
}

/**
 * The cell's one link, when the trimmed cell is exactly one markdown link and
 * nothing else; null otherwise (no link, two links, or text around it).
 *
 * @param {string} value - A raw tracker cell.
 * @returns {{label: string, target: string}|null}
 */
export function soleMarkdownLink(value) {
  const cell = String(value ?? '').trim();
  const links = scanMarkdownLinks(cell);
  if (links.length !== 1 || links[0].start !== 0 || links[0].end !== cell.length) return null;
  return { label: links[0].label, target: links[0].target };
}

// parseMarkdownLinks plus each link's span in `value` (`end` exclusive).
function scanMarkdownLinks(value) {
  const links = [];
  let cursor = 0;
  while (cursor < value.length) {
    const labelStart = value.indexOf('[', cursor);
    if (labelStart === -1) break;

    let labelEnd = -1;
    for (let i = labelStart + 1; i < value.length; i++) {
      if (value[i] === '\\') i++;
      else if (value[i] === ']') {
        labelEnd = i;
        break;
      }
    }
    // Any opener inside this label reaches the same closing bracket.
    // Once we exhaust the cell, there is no later complete label to try.
    if (labelEnd === -1) break;
    if (value[labelEnd + 1] !== '(') {
      cursor = labelEnd + 1;
      continue;
    }

    let depth = 1;
    let linkEnd = -1;
    for (let i = labelEnd + 2; i < value.length; i++) {
      if (value[i] === '\\') {
        i++;
      } else if (value[i] === '(') {
        depth++;
      } else if (value[i] === ')' && --depth === 0) {
        linkEnd = i;
        break;
      }
    }
    if (linkEnd === -1) {
      // Retry from after the label so a valid link inside a malformed
      // destination can still be found.
      cursor = labelEnd + 1;
      continue;
    }

    const target = markdownLinkDestination(value.slice(labelEnd + 2, linkEnd));
    if (target != null) links.push({ label: value.slice(labelStart + 1, labelEnd), target, start: labelStart, end: linkEnd + 1 });
    cursor = linkEnd + 1;
  }
  return links;
}

// A semicolon in a Markdown link title belongs to the link, not the list.
export function splitNoteSegments(notes) {
  if (!notes.includes('; ') || !notes.includes('](')) return notes.split('; ');
  const parts = [];
  const links = scanMarkdownLinks(notes);
  let start = 0, i = 0;
  for (const { index } of notes.matchAll(/; /g)) {
    while (i < links.length && links[i].end <= index) i++;
    if (links[i]?.start < index) continue;
    parts.push(notes.slice(start, index));
    start = index + 2;
  }
  parts.push(notes.slice(start));
  return parts;
}

// Spans of merge-tracker's "Report: <link>." fields inside free-form Notes.
// Keep the original Markdown, including escaped or balanced parentheses.
export function markedNotesReportLinks(notes) {
  const fields = [];
  const markers = [...notes.matchAll(/(?:^|\s)(Report:\s*)(?=\[)/gi)];
  if (!markers.length) return fields;
  const links = scanMarkdownLinks(notes);
  let i = 0;
  for (const marker of markers) {
    const from = marker.index + marker[0].length;
    while (i < links.length && links[i].end <= from) i++;
    const link = links[i];
    if (!link) break;
    // An unmatched '[' in earlier prose can make the scanned label start
    // before the marker. Never take a marker from the destination or title.
    if (from < link.start || from > link.start + link.label.length) continue;
    // Consume the complete link once, including any "Report: [" in its label.
    i++;
    const end = link.end;
    // Only the last field in the cell can omit the writer's period.
    if (end !== notes.length && !/^\.(?=;?(?:\s|$))/.test(notes.slice(end))) continue;
    fields.push({
      start: from - marker[1].length,
      end: end < notes.length ? end + 1 : end,
      link: notes.slice(from, end),
      reportNumber: reportNumberFromTarget(link.target),
    });
  }
  return fields;
}

/**
 * The posting URL a tracker `URL` cell points at, in either written form.
 *
 * The cell is written as a markdown link (`[careers.acme.com](https://…)`) so
 * the table stays readable — a raw posting URL runs to 141 characters and
 * pushes every other column off screen (#3516). Older trackers, and any row a
 * merge has not rewritten since, still carry the bare URL. Both forms must
 * produce the SAME dedup key, which is why the extraction lives HERE, in the
 * shared row parser, rather than inside merge-tracker alone.
 *
 * THE FAILURE THIS PREVENTS IS SILENT. `normalizeUrl()` (url-key.mjs) starts
 * with `new URL(s)` and returns '' when that throws, and '' means "this row has
 * no URL" — not "parse error". So handing it a markdown-wrapped cell does not
 * error: the row quietly drops out of merge-tracker's exact-match dedup tier
 * (Pass 0) and falls back to fuzzy company+role, where two genuinely distinct
 * postings at one employer merge into one row. The damage surfaces much later,
 * with nothing tying it back to a formatting change.
 *
 * The first http(s) link target wins; a cell with no link (a bare URL, `N/A`,
 * `—`, empty) is returned verbatim, so the callers' placeholder handling and
 * normalizeUrl()'s "no key is not a key" rule keep working unchanged.
 *
 * @param {string} cellValue - Raw `URL` cell from a tracker row.
 * @returns {string} The href, or the trimmed cell when it holds no link.
 */
export function extractCellUrl(cellValue) {
  const value = String(cellValue ?? '').trim();
  if (!value) return '';
  for (const link of parseMarkdownLinks(value)) {
    const target = String(link.target).trim().replace(/^<|>$/g, '');
    if (/^https?:\/\//i.test(target)) return target;
  }
  return value;
}

// URL cells that say "no URL" in words: the tracker's em-dash and hyphen
// empty-cell markers and N/A.
const URL_PLACEHOLDER_RE = /^(?:—|-|n\/a)$/i;

/**
 * Whether a URL cell names no posting: empty, or a placeholder. A reader that
 * falls back to the row's report has to ask this rather than test the cell for
 * truth: `—` is a truthy string, so it hides the report, and then nothing can
 * tell the row from another with the same title.
 *
 * @param {string} [cell] - A URL cell, raw or through extractCellUrl().
 * @returns {boolean}
 */
export function isUnsetUrlCell(cell) {
  const value = String(cell ?? '').trim();
  return value === '' || URL_PLACEHOLDER_RE.test(value);
}

function reportNumberFromTarget(rawTarget) {
  const target = String(rawTarget).trim().replace(/^<|>$/g, '');
  if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return null;
  const pathname = target.split(/[?#]/, 1)[0];
  const match = pathname.match(/(?:^|[\\/])reports[\\/]0*(\d+)-/i)
    || pathname.match(/(?:^|[\\/])0*(\d+)-[^\\/]*\.md$/i);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Report links a tracker row names, with the two numbers kept apart: the one
 * the link *points at* and the one the link *says*.
 *
 * `extractTrackerReportNumbers` below flattens both into one list on purpose —
 * for a membership test ("does this row reference report N?") a mismatched link
 * genuinely references both numbers, and collapsing them would hide the
 * collision that `find.mjs` and `set-status.mjs` exist to surface.
 *
 * A caller that needs report *identity* rather than membership needs the
 * opposite: `[5](../reports/006-globex-...md)` names one report, and it is the
 * target, because the target is the file whose contents the row will be joined
 * against. Treating both numbers as linked reports let salary-gap.mjs attach
 * two different companies' advertised figures to one row (#4368 review).
 *
 * The label is returned alongside so the disagreement can be reported instead
 * of silently discarded — a wrong label is a tracker typo worth fixing, and
 * only the caller knows whether it matters.
 *
 * @param {string} reportCell - Report cell, markdown link or bare path.
 * @param {string} [notesCell] - Free-form Notes cell, used when Report is empty.
 * @returns {{target: number, label: number|null}[]} One entry per resolvable
 *   link, in cell order. `label` is null when absent or non-numeric.
 */
export function extractTrackerReportLinks(reportCell, notesCell = '') {
  const value = String(reportCell ?? '').trim();
  if (!value || value === '-' || value === '—') return scanNotesForReportLinks(notesCell);

  const links = [];
  const markdownLinks = parseMarkdownLinks(value);
  for (const link of markdownLinks) {
    const target = reportNumberFromTarget(link.target);
    if (target == null) continue;
    const rawLabel = link.label.trim();
    const labelNum = /^\d+$/.test(rawLabel) ? parseInt(rawLabel, 10) : null;
    links.push({ target, label: labelNum != null && labelNum > 0 ? labelNum : null });
  }

  if (markdownLinks.length === 0) {
    const target = reportNumberFromTarget(value);
    if (target != null) links.push({ target, label: null });
  }
  // A layout with a Report column that simply has no link yet still falls back
  // to Notes, so a customized tracker behaves the same whether its Report cell
  // is absent or empty.
  return links.length > 0 ? links : scanNotesForReportLinks(notesCell);
}

/**
 * Extract report IDs referenced by one tracker Report cell.
 *
 * Both the numeric markdown label and the local report filename are returned.
 * Keeping both makes tracker drift visible instead of silently trusting one
 * side of a malformed link. External URLs are ignored even when their path
 * happens to contain a reports/ segment.
 *
 * @param {string} reportCell - Raw Report cell value.
 * @returns {number[]} Unique positive report IDs in encounter order.
 */
export function extractTrackerReportNumbers(reportCell, notesCell = '') {
  const numbers = new Set();
  for (const { target, label } of extractTrackerReportLinks(reportCell, notesCell)) {
    // Label first, then target: a mismatched link reports the number it claims
    // before the number it points at, which is the order callers already saw.
    if (label != null) numbers.add(label);
    numbers.add(target);
  }
  return [...numbers];
}

export function linkedReportNumbers(reportCell, notesCell) {
  // Link syntax decides the Notes fallback, not a parsed target: `[1](<missing)`
  // is a present-but-invalid link and must not borrow a number from Notes. The
  // label rule is parseMarkdownLinks': it ends at the first unescaped `]`.
  if (!/\[(?:\\[\s\S]|[^\]\\])*\]\(/.test(String(reportCell ?? ''))) return extractTrackerReportNumbers(reportCell, notesCell);
  // Reuse the tracker's canonical local-target validation. It rejects HTTP(S)
  // and protocol-relative links, and returns both numbers on a label/target
  // mismatch. Exactly one number therefore proves a local, self-consistent
  // report link. A present-but-invalid link must not fall back to Notes.
  const validated = extractTrackerReportNumbers(reportCell);
  return validated.length === 1 ? validated : [];
}

/**
 * Report links inside a free-form Notes cell.
 *
 * Customized trackers with no dedicated Report column embed the link in Notes
 * prose instead — the layout merge-tracker.mjs learned to read in 8668ac1, via
 * its own `extractReportNum(reportStr, notesStr)`. set-status.mjs read only the
 * Report cell, so `--report N` could not find a row merge-tracker had linked
 * happily (#3075).
 *
 * DELIBERATELY STRICTER than the Report-cell scan above, which is the same
 * scoping merge-tracker applies. The Report cell holds a report link by
 * contract, so a loose match there is safe; Notes is prose, and a link like
 * `[9](../notes/9-thing.md)` satisfies the generic `N-*.md` shape without being
 * a report at all. Requiring a `reports/` path segment is what keeps an
 * unrelated markdown link — or a job-posting URL in the same sentence — from
 * claiming to be a report number.
 *
 * @param {string} [notesCell] - Free-form Notes cell.
 * @returns {{target: number, label: null}[]} One entry per report link found.
 *   `label` is always null: a number in prose is not a link label.
 */
function scanNotesForReportLinks(notesCell) {
  const notes = String(notesCell ?? '').trim();
  if (!notes) return [];
  const seen = new Set();
  const links = [];
  for (const link of parseMarkdownLinks(notes)) {
    const target = String(link.target).trim().replace(/^<|>$/g, '');
    // Absolute URLs are never a local report path, and a posting URL is the
    // most likely thing to sit next to a report link in the same note.
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
    const pathname = target.split(/[?#]/, 1)[0];
    if (!/(?:^|[\\/])reports[\\/]/i.test(pathname)) continue;
    const match = pathname.match(/(?:^|[\\/])reports[\\/]0*(\d+)-/i);
    if (!match) continue;
    const num = parseInt(match[1], 10);
    if (!Number.isInteger(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    links.push({ target: num, label: null });
  }
  return links;
}

/**
 * Unicode-aware key for Via (agency) comparison.
 *
 * normalizeCompany()-style keys strip everything outside [a-z0-9], so
 * non-Latin agency names (リクルート, パーソル, …) all collapse to the same
 * empty key — which made the #1596 cross-channel guard treat two different
 * agencies as one channel and silently merge two real submissions. Keep
 * letters and digits of any script instead; NFKC first so full-width/
 * half-width variants compare equal.
 *
 * Shared by every Via consumer (merge-tracker dedup guard, analyze-patterns
 * channel buckets) so agency identity can't drift between scripts.
 *
 * @param {string} name - Raw Via cell or via= tag value.
 * @returns {string} Case-folded, punctuation-free, script-preserving key.
 */
export function normalizeVia(name) {
  return normalizeTextKey(name);
}

/**
 * Unicode-aware grouping key for any free-text tracker/report field.
 *
 * Same rule as normalizeVia(), generalized because Via is not the only field
 * keyed this way: verify-pipeline groups tracker rows and report files by
 * company+role with the same [a-z0-9] strip, so for a non-Latin pipeline every
 * company keys to '' and every role keys to '' — three unrelated 株式会社X all
 * land in one "possible duplicates" cluster (#2393). Keep letters and digits of
 * any script; NFKC first so full-width/half-width variants compare equal.
 *
 * Combining marks are kept too (\p{M}): NFKC composes Latin diacritics into
 * single code points, but Indic matras have no precomposed form, so stripping
 * marks would make Devanagari कंपनी and कपनी — or क and का — the same key and
 * re-introduce the exact collision this function exists to prevent.
 *
 * This is the one key every grouping consumer should share, so company/role
 * identity cannot drift between scripts the way Via identity did.
 *
 * `separator` exists because not every consumer wants a solid key: scan.mjs
 * keys role titles as space-separated words so "engineer (senior)" and
 * "engineer, senior" collapse without "data engineer" and "dataengineer"
 * merging. Passing ' ' keeps that shape while sharing this exact rule, so a
 * second private [a-z0-9] strip never has to exist to get it.
 *
 * @param {string} value - Raw cell value (company, role, agency, slug, …).
 * @param {string} [separator=''] - Replacement for each run of stripped chars.
 *   Passed straight to String.replace, so `$` is special ('$&' would re-insert
 *   the stripped run). Callers should pass a literal such as '' or ' '.
 * @returns {string} Case-folded, punctuation-free, script-preserving key.
 */
export function normalizeTextKey(value, separator = '') {
  // `value ?? ''` rather than String(value): a null/undefined cell must key to
  // '' like any other empty field, not to the literal strings "null"/"undefined"
  // — which would compare equal to each other and form a bogus group.
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    // Drop the combining dot that lowercasing a Turkish dotted capital leaves
    // behind. `'İ'.toLowerCase()` yields `i` + U+0307, not a plain `i`, so
    // `İstanbul Tekstil` and `Istanbul Tekstil` keyed differently while reading
    // identically on screen: the tracker treated one employer as two, and the
    // user had no way to see why (#2705, #2736, and verify-pipeline's duplicate
    // check, which returned a false green because of it).
    //
    // NO `NFD` here, and that is the whole safety property. NFKC leaves ż, ė
    // and ġ as SINGLE precomposed code points, so this strip cannot reach
    // their dots — while `i` + U+0307 has no precomposed form and stays
    // exposed. Decomposing first (NFD → strip → NFC) looks equivalent and is
    // not: it collapsed Żubr/Zubr, Ėmė/Eme and Ġenerali/Generali, which is
    // Polish, Lithuanian and Maltese losing the distinction (caught in main
    // by career-ops-ui, 12-ago). The protection is structural, not a list.
    .replace(/̇/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, separator)
    .trim();
}

/**
 * Strip trailing punctuation and a markdown autolink wrapper from a raw
 * `**URL:**` token. Punctuation first: `<https://…/job>,` must become the bare
 * URL, not `https://…/job>` (angle-first leaves the `>` when a comma follows).
 *
 * A trailing `)` is stripped only while the token has more `)` than `(`. One
 * that closes a `(` inside the URL is part of it: `…/eng-(remote)` must not
 * become `…/eng-(remote`, which keys differently from the same posting's URL
 * carried verbatim in a TSV and splits one posting into two tracker rows. The
 * `)` of a wrapping `(see https://…/job)` has no partner and is still dropped.
 *
 * @param {string} token
 * @returns {string}
 */
export function unwrapReportUrlToken(token) {
  let url = String(token);
  let depth = 0;
  for (const ch of url) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
  }
  for (;;) {
    const last = url.at(-1);
    if (last === ',' || last === '.' || last === ';') url = url.slice(0, -1);
    else if (last === ')' && depth < 0) {
      url = url.slice(0, -1);
      depth++;
    } else break;
  }
  return url.replace(/^<|>$/g, '');
}

/**
 * The posting URL recorded in the first of `reportNumbers` whose report file in
 * `reportsRoot` has a `**URL:**` line that `accept` takes. Lives here, not in
 * history-ats-seeds.mjs, because liveness-core.mjs needs it and the web app
 * loads liveness-core: it must not pull in tracker-utils.mjs and its npm
 * dependencies, which the web install does not have.
 */
export function reportUrlForNumbers(reportNumbers, reportsRoot, accept) {
  if (!reportsRoot || !existsSync(reportsRoot) || reportNumbers.length === 0) return null;
  let filenames;
  try { filenames = readdirSync(reportsRoot); } catch { return null; }
  for (const reportNum of reportNumbers) {
    const reportName = filenames.find((name) => new RegExp(`^0*${reportNum}-.*\\.md$`, 'i').test(name));
    if (!reportName) continue;
    let report;
    try { report = readFileSync(join(reportsRoot, reportName), 'utf-8'); } catch { continue; }
    const match = report.match(/\*\*URL:\*\*[ \t]*(\S+)/);
    if (!match) continue;
    const url = unwrapReportUrlToken(match[1]);
    if (accept(url)) return url;
  }
  return null;
}

// A date in a Status cell and whatever joins it to the state: `Applied 2026-01-02`,
// `Applied - 2026-01-02`, `Applied: 2026-01-02`, `Applied (2026-01-02)`,
// `Applied on 2026-01-02`. Group 1 is the text after it.
const STATUS_DATE_RE = /\s*(?:[-–—,:/(]\s*)?(?:\bon\s+)?\d{4}-\d{2}-\d{2}\)?(.*)$/i;
// The same date written ahead of the state: `2026-01-02 Applied`, or in
// parentheses, `(2026-01-02) Applied`. Group 1 or group 2 is the date.
const LEADING_STATUS_DATE_RE = /^(?:\((\d{4}-\d{2}-\d{2})\)|(\d{4}-\d{2}-\d{2})\b)[\s,:–—-]*/;

/** A Status cell without its bold or a leading date. */
function withoutBoldOrLeadingDate(input) {
  return String(input ?? '').replace(/\*\*/g, '').trim().replace(LEADING_STATUS_DATE_RE, '');
}

/**
 * A raw Status cell without the decoration legacy trackers carry: markdown
 * bold and a date (`**Applied**`, `Applied 2026-01-02`, `Applied (2026-01-02)`).
 * What is left is the spelling states.yml resolves, a label or an alias,
 * unchanged.
 *
 * The read side resolves a cell through this (resolveCanonicalStateId()), so a
 * writer that copies a cell must strip it the same way. Otherwise it writes a
 * value its own readers ranked as a known state but that
 * resolveCanonicalState() reads as unknown.
 *
 * @param {*} input - Raw status cell from applications.md.
 * @returns {string}
 */
export function stripStatusDecoration(input) {
  return withoutBoldOrLeadingDate(input).replace(STATUS_DATE_RE, '').trim();
}

/**
 * What a Status cell says after its date (`Applied 2026-01-02 via referral`).
 * It is no part of any state, so a writer that strips the date has to put it
 * somewhere else. Empty when the cell has no date, or nothing after one.
 *
 * @param {*} input - Raw status cell from applications.md.
 * @returns {string}
 */
export function statusTextAfterDate(input) {
  return withoutBoldOrLeadingDate(input).match(STATUS_DATE_RE)?.[1].trim() ?? '';
}

/** Not checked as a real calendar day. That is the caller's job. */
export function statusDateInCell(input) {
  const raw = String(input ?? '').replace(/\*\*/g, '').trim();
  const leading = raw.match(LEADING_STATUS_DATE_RE);
  if (leading) return leading[1] ?? leading[2];
  const matched = withoutBoldOrLeadingDate(input).match(STATUS_DATE_RE);
  const date = matched?.[0].match(/\d{4}-\d{2}-\d{2}/);
  return date ? date[0] : '';
}
