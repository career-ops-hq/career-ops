#!/usr/bin/env node
/**
 * fix-report-links.mjs — Repair tracker rows whose Report link points at a missing file
 *
 * verify-pipeline.mjs (Check 3) reports `Report not found: ...` for every row
 * whose Report cell links to a file that is not on disk, but it is read-only.
 * This script is the explicit, previewed, backed-up repair: it rewrites ONLY
 * that one cell to `—` (the tracker's existing "no report" value). Every other
 * cell, the row order, the cell padding and the file's line endings (LF/CRLF)
 * are left byte-for-byte as they were; nothing is re-sorted or re-formatted.
 *
 * "Broken" is decided by findDeadReportLink() in tracker-utils.mjs, the same
 * function verify-pipeline and merge-tracker use, so the tools always agree on
 * which rows are broken. It does not guess WHY a report is missing (#4748).
 *
 * A Report cell that is anything other than exactly one markdown link (two
 * links, link plus text) is never rewritten: it is listed under "skipped,
 * please check by hand" instead.
 *
 * Run: node fix-report-links.mjs [--dry-run]
 */

import { readFileSync, existsSync, statSync } from 'fs';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { openTrackerTransaction, findDeadReportLink, trackerLinkDirsFor, writeFileAtomic } from './tracker-utils.mjs';
import {
  resolveColumns, parseTrackerRow, firstLinkTarget, soleMarkdownLink, replaceTrackerCell, resolveTrackerHeader, resolveTrackerTable,
  detectColumns, isSeparatorRow, splitTrackerCells,
} from './tracker-parse.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const NO_REPORT = '—';

/**
 * Scan tracker lines and rewrite dead single-link Report cells to `—`.
 * Pure: touches no files. Exported so tests can call it directly.
 *
 * @param {string[]} lines - Tracker content split on '\n' (a CR stays on its line).
 * @param {string|string[]} trackerDir - Directory (or directories, see trackerLinkDirsFor) containing the tracker file.
 * @param {string} dataRoot - Data root.
 * @param {{stat?: Function}} [options] - Test seam for filesystem inspection.
 * @returns {{lines: string[], changed: object[], skipped: object[], inspectionErrors: object[], hasReportColumn: boolean}}
 */
export function fixReportLinks(lines, trackerDir, dataRoot, options = {}) {
  const COLS = resolveColumns(lines);
  // The tracker's own header, not the first table that looks like one: an example
  // pasted above the real header would otherwise supply the Report index, and on a
  // custom column order that index is the PDF cell.
  const headerColumns = resolveTrackerHeader(lines, { allowTabs: true, allowIndentation: true });
  const REPORT_COL = (headerColumns ?? COLS).report;
  if (REPORT_COL == null) return { lines, changed: [], skipped: [], inspectionErrors: [], hasReportColumn: false };
  // A row whose cells are tab-separated, or that is indented, is a live
  // application: verify-pipeline.mjs reports its dead Report link, set-status
  // and the dashboard read it. Reading with the pipe-only split here made this
  // repair blind to it - "0 dead report link(s) found" over a row the checker
  // had just named - so the tool that exists to fix what Check 3 reports never
  // reached the row.
  const PARSE_OPTIONS = { allowTabs: true, allowIndentation: true };
  // A row that only reads in those layouts needs a header that reads in them
  // too: resolving the map from the pipe-only header and then indexing an
  // indented row with it points COLS.report at whatever the header's layout put
  // there - on a tracker with Location before Score, the PDF cell. When there is
  // no such header the row is listed for review instead of rewritten.

  // The map belongs to the table it was read from, so the repair stays inside
  // that table: applied to every line it reached an example pasted above the
  // tracker, and on a different column order the example's Notes cell is the
  // Report index - a link in that note was replaced with the "no report" marker
  // and the note was gone (coderabbit Major on #10433). With no table to resolve,
  // every line stays a candidate and the legacy map reads what it always read.
  const table = headerColumns ? resolveTrackerTable(lines, PARSE_OPTIONS) : null;
  const rowStart = table && table.separatorIdx >= 0 ? table.separatorIdx + 1 : 0;
  let rowEnd = table && table.endIdx > rowStart ? table.endIdx : lines.length;
  // A blank line inside the tracker does not end it. Stopping at the gap left
  // every row below it unrepaired while the checker still reported their dead
  // links, and those rows then surfaced again as "left alone, please check by
  // hand" rows of a table that was never selected. The scan carries on across
  // blank lines and stops at the next header (a line followed by a separator),
  // at a line that is not a row, or at the end of the file.
  if (table) {
    let scan = rowEnd;
    while (scan < lines.length) {
      const line = lines[scan];
      if (line.trim() === '') { scan++; continue; }
      const next = lines[scan + 1];
      if (next !== undefined
          && isSeparatorRow(splitTrackerCells(next).join('|').trimStart())) break;
      if (!line.trimStart().startsWith('|') && !line.includes('\t')) break;
      scan++;
    }
    rowEnd = scan;
  }

  const out = lines.slice();
  const changed = [];
  const skipped = [];
  const inspectionErrors = [];
  for (let i = rowStart; i < rowEnd; i++) {
    const rowCols = headerColumns ?? COLS;
    const plainRow = parseTrackerRow(lines[i], rowCols);
    const row = plainRow ?? parseTrackerRow(lines[i], rowCols, PARSE_OPTIONS);
    if (!row) continue; // header, separator, non-row, or a row missing cells
    if (!plainRow && !headerColumns) {
      // The row only reads in the tab/indented layout and there is no header
      // that reads in it either: nothing trustworthy to index it with.
      skipped.push({
        num: row.num, company: row.company, role: row.role, cell: row.report, line: i + 1,
        link: firstLinkTarget(row.report),
        reason: "this row's layout has no header to read its columns from",
      });
      continue;
    }

    const firstLink = firstLinkTarget(row.report);
    // Any Report cell that contains a link but is not exactly one bare link is
    // ambiguous by contract. Surface it for manual review before inspecting the
    // first target: otherwise a live first link hides a dead later link.
    if (firstLink !== null && !soleMarkdownLink(row.report)) {
      skipped.push({
        num: row.num, company: row.company, role: row.role,
        link: firstLink, cell: row.report, line: i + 1,
      });
      continue;
    }

    let inspectionFailure = null;
    const link = findDeadReportLink(row.report, trackerDir, dataRoot, {
      stat: options.stat,
      onInspectionError: (failure) => { inspectionFailure = failure; },
    });
    if (inspectionFailure) {
      inspectionErrors.push({
        num: row.num, company: row.company, role: row.role, cell: row.report,
        line: i + 1, ...inspectionFailure,
      });
      continue;
    }
    if (link === null) continue; // no link (—, N/A, empty) or it resolves

    const info = { num: row.num, company: row.company, role: row.role, link, cell: row.report, line: i + 1 };

    // One cell, in the reader's own index space: a pipe folded into Notes is
    // replaced where the reader folded it, and the indentation, the other cells'
    // padding, the row's separator and its closing-pipe style all come back as
    // they were.
    const next = replaceTrackerCell(lines[i], rowCols, rowCols.report, NO_REPORT, PARSE_OPTIONS);
    if (next === null) {
      skipped.push({ ...info, reason: 'this row could not be read back in its own layout' });
      continue;
    }
    out[i] = next;
    changed.push(info);
  }
  // Rows of a table that was not selected are outside this repair, which is
  // right - the selected table's map must not rewrite another table's cells - but
  // silent. A tracker written as an indented block loses to a flush-left example
  // above it, and its dead links were then left alone with no line of output
  // saying so. The rows that read in their own layout are listed instead, so the
  // ambiguous case is visible for a human to settle (coderabbit Minor on #10433).
  if (table) {
    // Each unselected table is read with its own header and its own bounds. The
    // selected table's map read an example's Report cell from the wrong index
    // when the example ordered its columns differently, so a dead link there was
    // reported as a live one and a different cell was listed as its report
    // (coderabbit Minor on #10433). A failure to inspect one of these rows is
    // recorded like any other instead of being dropped with no line of output.
    for (const other of unselectedTableBounds(lines, rowStart, rowEnd)) {
      const otherMap = detectColumns(lines.slice(other.headerIdx, other.end), PARSE_OPTIONS)
        ?? headerColumns ?? COLS;
      for (let i = other.start; i < other.end; i++) {
        // A row of the tracker itself is never "another table's row", even when
        // the bounds of that table reach over it: a repaired row was also
        // listed as left alone, so the same link appeared twice with opposite
        // meanings.
        if (i >= rowStart && i < rowEnd) continue;
        const line = lines[i];
        if (!line.trimStart().startsWith('|')) continue;
        if (line === line.trimStart() && !line.includes('\t')) continue;
        if (isSeparatorRow(splitTrackerCells(line).join('|').trimStart())) continue;
        const row = parseTrackerRow(line, otherMap, PARSE_OPTIONS);
        if (!row) continue;
        let inspectionFailure = null;
        const link = findDeadReportLink(row.report, trackerDir, dataRoot, {
          stat: options.stat,
          onInspectionError: (failure) => { inspectionFailure = failure; },
        });
        if (inspectionFailure) {
          inspectionErrors.push({
            num: row.num, company: row.company, role: row.role, cell: row.report,
            line: i + 1, ...inspectionFailure,
          });
          continue;
        }
        if (link === null) continue;
        skipped.push({
          num: row.num, company: row.company, role: row.role, cell: row.report, line: i + 1,
          link: firstLinkTarget(row.report),
          reason: 'this row is in a table that was not selected as the tracker, so its report link was not inspected',
        });
      }
    }
  }

  return { lines: out, changed, skipped, inspectionErrors, hasReportColumn: true };
}

const KNOWN_FLAGS = ['--help', '-h', '--dry-run'];
const USAGE = `Usage: node fix-report-links.mjs [options]

  Rewrites the Report cell of tracker rows whose markdown link points at a
  missing file to "${NO_REPORT}". Nothing else in the file changes.

  Options:
  --dry-run        List the rows that would change without writing applications.md
  -h, --help       Show this help and exit
  `;

// unselectedTableBounds returns the row range of every table outside the
// tracker: a table starts under its header's separator and ends at the first
// line that is not a table line, so a scan reads each table's own rows and
// nothing else.
function unselectedTableBounds(lines, rowStart, rowEnd) {
  const tables = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (i >= rowStart && i < rowEnd) continue;
    if (!lines[i].trimStart().startsWith('|')) continue;
    if (!isSeparatorRow(splitTrackerCells(lines[i + 1]).join('|').trimStart())) continue;
    let end = i + 2;
    // A separator-led header starts the next table: a scan that only looked for
    // the end of the pipe lines ran one table's bounds over the header and rows
    // of the table directly below it, so that table was read with the map above
    // it and its dead links never reached the manual-review list.
    while (end < lines.length && lines[end].trimStart().startsWith('|')
        && !isSeparatorRow(splitTrackerCells(lines[end + 1] ?? '').join('|').trimStart())) end++;
    tables.push({ headerIdx: i, start: i + 2, end });
    i = end - 1;
  }
  return tables;
}

function describe(info) {
  return `#${info.num} ${info.company} — ${info.role}: ${info.link}`;
}

const IS_CLI = isMainModule(import.meta.url);

if (IS_CLI) {
const args = process.argv.slice(2);

// Unrecognized flags exit 1 naming the flag; --help/-h print USAGE and exit 0.
validateFlags(args, KNOWN_FLAGS, USAGE);

const DRY_RUN = args.includes('--dry-run');
const CAREER_OPS = getCareerOpsRoot();
const APPS_FILE = resolveTrackerPath(CAREER_OPS);

if (!existsSync(APPS_FILE)) {
  console.log('No applications.md found. Nothing to fix.');
  process.exit(0);
}

let trackerTransaction = null;
if (!DRY_RUN) {
  try {
    trackerTransaction = await openTrackerTransaction(APPS_FILE);
  } catch (err) {
    console.error(`Cannot acquire tracker lock: ${err.message}`);
    process.exit(1);
  }
  process.once('exit', () => {
    try { trackerTransaction.close(); } catch {}
  });
}
try {
const content = trackerTransaction ? trackerTransaction.read() : readFileSync(APPS_FILE, 'utf-8');
const result = fixReportLinks(content.split('\n'), trackerLinkDirsFor(CAREER_OPS), CAREER_OPS);

if (!result.hasReportColumn) {
  console.log('The tracker has no Report column. Nothing to fix.');
  process.exit(0);
}

for (const c of result.changed) {
  console.log(`${DRY_RUN ? 'Would rewrite' : 'Rewrote'} ${describe(c)}`);
}

if (result.skipped.length > 0) {
  // Two kinds of skip: a Report cell that is not one bare link (the reader's own
  // contract), and a row whose layout has no header to read its columns from.
  // Saying "not a single link" over the second kind names the wrong reason.
  const notALink = result.skipped.filter((s) => !s.reason);
  const noHeader = result.skipped.filter((s) => s.reason);
  if (notALink.length > 0) {
    console.log(`\n⚠️  ${notALink.length} row(s) skipped, please check by hand (Report cell is not a single link):`);
    for (const s of notALink) {
      console.log(`  #${s.num} (line ${s.line}) ${s.company} — ${s.role}: "${s.cell}"`);
    }
  }
  if (noHeader.length > 0) {
    console.log(`\n⚠️  ${noHeader.length} row(s) left alone, please check by hand:`);
    for (const s of noHeader) {
      console.log(`  #${s.num} (line ${s.line}) ${s.company} — ${s.role}: ${s.reason}`);
    }
  }
}

if (result.inspectionErrors.length > 0) {
  console.log(`\n⚠️  ${result.inspectionErrors.length} row(s) preserved because the report target could not be inspected:`);
  for (const item of result.inspectionErrors) {
    const details = item.errors.map(({ path, error }) => `${path} (${error.code ?? error.message})`).join('; ');
    console.log(`  #${item.num} (line ${item.line}) ${item.company} — ${item.role}: ${details}`);
  }
}

console.log(`\n📊 ${result.changed.length} dead report link(s) ${DRY_RUN ? 'found' : 'fixed'}`);

if (DRY_RUN) {
  console.log('(dry-run — no changes written)');
} else if (result.changed.length > 0) {
  // Backup first. Written from the bytes this run parsed (read inside the
  // lock), next to the transaction's canonical path: copying APPS_FILE again
  // would follow a CAREER_OPS_TRACKER symlink and put the backup beside the
  // link, or capture an edit made by a writer that bypasses the lock. It takes
  // the tracker's mode: a chmod 600 tracker must not leave a world-readable copy.
  const backupPath = `${trackerTransaction.path}.pre-fix-links.bak`;
  writeFileAtomic(backupPath, content, { mode: statSync(trackerTransaction.path).mode & 0o777 });
  trackerTransaction.replace(result.lines.join('\n'));
  console.log(`✅ Written to ${trackerTransaction.path} (backup: ${backupPath})`);
} else {
  console.log('✅ No changes needed');
}
} finally {
  trackerTransaction?.close();
}
} // end IS_CLI
