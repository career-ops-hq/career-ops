/**
 * scan-history-columns.mjs — the column layout of `scan-history.tsv`, and the
 * way to read a row by column name instead of by position.
 *
 * The file is positional and append-only. Every scanner appends one row per
 * posting it has seen; a column added later goes at the END of every newer
 * row, and rows written before it existed simply stop short. The header is
 * written only when the file is created and never rewritten, so an existing
 * file can carry an older, shorter header than its newest rows — or none at
 * all. That makes the order declared here, not the file's own header, the
 * authority on what each position means.
 *
 * What each column holds is documented in the Scan History table of
 * `modes/scan.md`. Adding a column: append its name to
 * {@link SCAN_HISTORY_COLUMNS}, fill it in the scanner's row writer
 * (`formatScanHistoryRow` in `scan.mjs`), and add a row to that table.
 *
 * Neither helper recognises the header row: its `url` cell is the literal
 * `url`, and callers skip it.
 *
 * Cells are stored with reversible spreadsheet-formula escaping
 * (`lib/tsv-formula-escape.mjs`), which {@link parseScanHistoryLine} undoes. A
 * reader that splits lines itself sees the stored form.
 *
 * A real history grows to hundreds of megabytes, almost all of it
 * observational rows (`skipped_title` and the like). Reading it as one string
 * costs about twice its size in RAM, and parsing every row multiplies that.
 * {@link forEachScanHistoryLine} streams the file a chunk at a time, and
 * {@link scanHistoryCell} reads one cell without splitting the line, so a
 * reader keeps only the rows it needs.
 *
 * No dependency beyond `fs` and `lib/tsv-formula-escape.mjs`, so any script
 * can import it without loading the scanner.
 */

import { closeSync, existsSync, openSync, readSync } from 'fs';
import { unescapeFormulaCell } from './tsv-formula-escape.mjs';

/**
 * The columns of `scan-history.tsv`, in file order — shared by the scanner's
 * row writer, the header of a freshly created file and every reader that goes
 * through {@link parseScanHistoryLine}.
 *
 * Append only: a new name goes at the END, never in between, and existing
 * names never move. Readers that still index the file by position rely on
 * that; list every scan-history reader with
 * `grep -rln "scan-history" --include=*.mjs --include=*.ts .`.
 */
export const SCAN_HISTORY_COLUMNS = Object.freeze([
  'url',
  'first_seen',
  'portal',
  'title',
  'company',
  'status',
  'location',
  'fingerprint',
  'posted_at',
  'trust_score',
  'trust_flags',
  'normalized_company',
  'requisition_id',
  'language',
  'listing_key',
  'closes_at',
  'employment_type',
  'normalized_location',
  'work_mode',
  'metro',
]);

/**
 * Statuses recorded for VISIBILITY only, which must never pin a URL for dedup.
 *
 * Every other skipped status describes the posting: a dead URL stays dead
 * until the configured recheck window releases it (see
 * RECHECKABLE_SCAN_HISTORY_STATUSES), a blocked host stays blocked, so pinning
 * saves a later scan the work. These four describe something else.
 *
 * `skipped_title`, `skipped_location` and `skipped_age` describe the user's
 * CONFIG — `title_filter`, `location_filter` and `max_posting_age_days` are
 * settings they edit. Pinning would mean a role dropped under the old setting
 * never resurfaces under the new one, which is the opposite of what recording
 * the drop is for: a keyword added to `title_filter.positive` has to hand back
 * the titles it now matches. For those three, not pinning is also free: each
 * cut runs on data the provider already returned, before any liveness
 * verification, so a re-scan of one of these URLs costs no extra request.
 *
 * `skipped_no_apply_control` describes the CHECK: the browser classifier did
 * not see an Apply control, which is not proof the posting is closed. On
 * boards whose button it does not recognise, pinning would drop a live posting
 * once and never offer it again (#4832). Unlike the other two, this verdict
 * comes from a browser load, so every `--verify` scan re-opens the posting for
 * as long as the provider lists it. That is the accepted price: a slower
 * `--verify` beats a posting lost for good, and it shrinks as the classifier
 * learns each board, since a posting that reads `active` gets an `added` row
 * and stops coming back.
 *
 * `skipped_content`, `skipped_visa` and `skipped_country_eligibility` are
 * scan-dayforce.mjs's rows for its `content_filter`, visa and
 * `country_eligibility_filter` cuts: CONFIG again, by the same reasoning as the
 * first three. They were missing here, so they fell through to the permanent
 * pin, and widening one of those filters never handed back a Dayforce posting
 * it had dropped. (scan.mjs counts the same cuts and records no row for them.)
 *
 * `skipped_salary`, `skipped_workplace` and `skipped_employment_type` are
 * scan.mjs's rows for those three filters, written only when the posting's place
 * changed, so the place it remembers stays current. CONFIG again.
 *
 * `collectSeenCompanyRoles` needs no companion change — it already seeds from
 * `added` rows alone.
 */
export const OBSERVATIONAL_SCAN_HISTORY_STATUSES = new Set([
  'skipped_title',
  'skipped_location',
  'skipped_age',
  'skipped_no_apply_control',
  'skipped_content',
  'skipped_visa',
  'skipped_country_eligibility',
  'skipped_experience',
  'skipped_salary',
  'skipped_workplace',
  'skipped_employment_type',
]);


/**
 * The data lines of a scan-history.tsv text, with line 0 dropped only when it
 * IS the header. A headerless legacy file starts with a data row, and a reader
 * that always dropped line 0 lost that row. #4807 fixed this in scan.mjs's
 * collectSeenUrls; the other readers kept the blind `.slice(1)`, so one file
 * could be read with its first row in one place and without it in another.
 *
 * @param {string|null|undefined} text - Raw scan-history.tsv content.
 * @returns {string[]}
 */
export function scanHistoryDataLines(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].startsWith('url\t')) lines.shift();
  return lines;
}
/**
 * One scan-history line as a record keyed by {@link SCAN_HISTORY_COLUMNS},
 * each cell with the formula escaping undone. A cell the line is too short to
 * carry is ''.
 *
 * @param {string} line - One raw line of scan-history.tsv.
 * @returns {Record<string, string>}
 */
export function parseScanHistoryLine(line) {
  const cells = String(line ?? '').split('\t');
  const row = {};
  for (let i = 0; i < SCAN_HISTORY_COLUMNS.length; i++) {
    row[SCAN_HISTORY_COLUMNS[i]] = unescapeFormulaCell(cells[i] ?? '');
  }
  return row;
}

/**
 * Every data row of a scan-history file, parsed once.
 *
 * Callers that need several views (seen URLs, posting attributes, company
 * roles, fingerprints) share this array. Parsing the text again would repeat
 * the split and the formula unescape for every view. The header rule stays in
 * {@link scanHistoryDataLines}, so a headerless file still keeps its first row.
 *
 * @param {string|null|undefined} text - Raw scan-history.tsv content.
 * @returns {Array<Record<string, string>>}
 */
export function parsedScanHistory(text) {
  const rows = [];
  for (const line of scanHistoryDataLines(text)) {
    if (!line.trim()) continue;
    rows.push(parseScanHistoryLine(line));
  }
  return rows;
}

/**
 * Whether a scan-history line reaches the named column at all (the cell itself
 * may still be empty). {@link parseScanHistoryLine} reads a missing cell as '',
 * so a reader that must tell "absent" from "empty" asks this instead.
 *
 * @param {string} line - One raw line of scan-history.tsv.
 * @param {string} column - A name from {@link SCAN_HISTORY_COLUMNS}.
 * @returns {boolean}
 */
export function scanHistoryLineHasColumn(line, column) {
  const index = SCAN_HISTORY_COLUMNS.indexOf(column);
  if (index === -1) throw new Error(`scan-history-columns: unknown column "${column}"`);
  return String(line ?? '').split('\t').length > index;
}

/**
 * The raw (still formula-escaped) cell at `index` of a scan-history line, or
 * '' when the line stops short of it. Walks the tabs instead of splitting the
 * line, so a reader can test one cell of a row it will then skip.
 *
 * @param {string} line - One raw line of scan-history.tsv.
 * @param {number} index - Zero-based column position.
 * @returns {string}
 */
export function scanHistoryRawCell(line, index) {
  let start = 0;
  for (let i = 0; i < index; i++) {
    const tab = line.indexOf('\t', start);
    if (tab === -1) return '';
    start = tab + 1;
  }
  const end = line.indexOf('\t', start);
  return end === -1 ? line.slice(start) : line.slice(start, end);
}

const COLUMN_INDEX = new Map(SCAN_HISTORY_COLUMNS.map((name, i) => [name, i]));

/**
 * One cell of a scan-history line by column name, with the formula escaping
 * undone: the same value {@link parseScanHistoryLine} gives for that column.
 *
 * @param {string} line - One raw line of scan-history.tsv.
 * @param {string} column - A name from {@link SCAN_HISTORY_COLUMNS}.
 * @returns {string}
 */
export function scanHistoryCell(line, column) {
  const index = COLUMN_INDEX.get(column);
  if (index === undefined) throw new Error(`scan-history-columns: unknown column "${column}"`);
  return unescapeFormulaCell(scanHistoryRawCell(String(line ?? ''), index));
}

const STREAM_CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * Call `fn` with each data line of a scan-history file, reading it a chunk at
 * a time, so memory stays O(one chunk + what `fn` keeps) whatever the file's
 * size. The lines are the ones {@link scanHistoryDataLines} gives for the
 * file's text: split on `\n`, a `\r` before it dropped, the final segment
 * passed even when empty, and line 0 skipped only when it is the header.
 *
 * Each line is decoded from its own bytes, so a string `fn` keeps holds that
 * line alone, never the chunk around it. A `\n` byte is never part of a
 * multi-byte UTF-8 character, so splitting the bytes first cannot cut one.
 *
 * A missing file yields no line. Any other read error (EISDIR for a
 * directory) throws, as `readFileSync` did.
 *
 * @param {string} filePath - Path to scan-history.tsv.
 * @param {(line: string) => void} fn
 * @param {{chunkBytes?: number}} [options] - Chunk size; tests shrink it.
 */
export function forEachScanHistoryLine(filePath, fn, { chunkBytes = STREAM_CHUNK_BYTES } = {}) {
  if (!filePath || !existsSync(filePath)) return;
  const fd = openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(chunkBytes);
    let first = true;
    // Bytes of a line that started in an earlier chunk.
    let carry = null;
    const emit = (bytes, start, end, terminated) => {
      if (terminated && end > start && bytes[end - 1] === 0x0d) end--;
      let line = bytes.toString('utf8', start, end);
      if (first) {
        first = false;
        if (line.startsWith('\uFEFF')) line = line.slice(1);
        if (line.startsWith('url\t')) return;
      }
      fn(line);
    };
    for (;;) {
      const read = readSync(fd, chunk, 0, chunkBytes, null);
      if (read === 0) break;
      const view = chunk.subarray(0, read);
      let start = 0;
      for (let nl = view.indexOf(0x0a, start); nl !== -1; nl = view.indexOf(0x0a, start)) {
        if (carry) {
          const joined = Buffer.concat([carry, view.subarray(start, nl)]);
          carry = null;
          emit(joined, 0, joined.length, true);
        } else {
          emit(view, start, nl, true);
        }
        start = nl + 1;
      }
      if (start < read) {
        const rest = view.subarray(start, read);
        carry = carry ? Buffer.concat([carry, rest]) : Buffer.from(rest);
      }
    }
    if (carry) emit(carry, 0, carry.length, false);
    else emit(Buffer.alloc(0), 0, 0, false);
  } finally {
    closeSync(fd);
  }
}

/**
 * {@link forEachScanHistoryLine} for text already in memory: the same lines,
 * through {@link scanHistoryDataLines}. Lets one reader serve both a path and
 * the text-taking exports that tests and callers use.
 *
 * @param {string|null|undefined} text - Raw scan-history.tsv content.
 * @param {(line: string) => void} fn
 */
export function forEachScanHistoryTextLine(text, fn) {
  for (const line of scanHistoryDataLines(text)) fn(line);
}
