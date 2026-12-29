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
import { resolveColumns, resolveTrackerTable, parseTrackerRow, replaceTrackerCell, firstLinkTarget, soleMarkdownLink } from './tracker-parse.mjs';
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
const PARSE_OPTIONS = { allowTabs: true, allowIndentation: true };

export function fixReportLinks(lines, trackerDir, dataRoot, options = {}) {
  // The tracker's own table and the row layout it is written in: a tracker with
  // a tab-separated or indented row is repaired like any other, and the map is
  // the one the tracker's header gives, not an example's above it (coderabbit on
  // #10433).
  const table = resolveTrackerTable(lines, PARSE_OPTIONS);
  const COLS = table?.map ?? resolveColumns(lines, PARSE_OPTIONS);
  if (COLS.report == null) return { lines, changed: [], skipped: [], inspectionErrors: [], hasReportColumn: false };

  const out = lines.slice();
  const changed = [];
  const skipped = [];
  const inspectionErrors = [];
  for (let i = 0; i < lines.length; i++) {
    const row = parseTrackerRow(lines[i], COLS, PARSE_OPTIONS);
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

    // Replace one cell in the reader's own index space. The raw split is not that
    // space: a pipe typed into Notes is folded into the cell before it by the
    // reader, so indexing the raw parts wrote `—` into the tail of a note and left
    // the dead Report link in place (coderabbit on #10433). Everything else on the
    // line - indentation, padding, the row's separator, its closing-pipe style -
    // comes back as it was.
    const rebuilt = replaceTrackerCell(lines[i], COLS, COLS.report, NO_REPORT, PARSE_OPTIONS);
    if (rebuilt === null) {
      inspectionErrors.push({
        num: row.num, company: row.company, role: row.role, cell: row.report, line: i + 1,
        errors: [{ path: `line ${i + 1}`, error: { code: 'row-unreadable', message: 'the row could not be read back in this layout' } }],
      });
      continue;
    }
    out[i] = rebuilt;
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
    while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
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
