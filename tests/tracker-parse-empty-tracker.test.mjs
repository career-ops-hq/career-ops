// tests/tracker-parse-empty-tracker.test.mjs
//
// An empty tracker is still the tracker. The selection skipped a headed table
// with no rows before the indentation rule could apply, so a tracker that held
// nothing but its header lost to a populated indented example pasted under it,
// and every reader that slices by `trackerRowLines` reported the example's rows
// as applications (coderabbit Minor on #10434).
import { pass, fail } from './helpers.mjs';
import { trackerRowLines, resolveTrackerTable } from '../tracker-parse.mjs';

console.log('\ntracker-parse.mjs — an empty tracker is still the tracker');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|';
const EXAMPLE = '| 9 | 2026-01-09 | ExampleCo | Coordinator | 9.9/5 | Hired | ✅ | — | example |';

{
  const lines = ['# Applications Tracker', '', HEADER, SEP, '', `  ${HEADER}`, `  ${SEP}`, `  ${EXAMPLE}`, ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.headerIdx === 2 && rows.length === 0) {
    pass('an empty flush-left tracker wins over a populated indented example, and reports no rows');
  } else {
    fail(`the example displaced the empty tracker: headerIdx=${table && table.headerIdx} rows=${JSON.stringify(rows)}`);
  }
}

// No headed table at all is the headerless file, which still reads every line:
// the callers' legacy map depends on that.
{
  const lines = ['# Applications Tracker', '', '| 1 | 2026-09-01 | Acme Corp | Fullstack Engineer | 4.0/5 | Evaluated | ✅ | [1](reports/1.md) |  |'];
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (rows.length === lines.length) {
    pass('a headerless file still returns every line');
  } else {
    fail(`headerless fallback changed: ${JSON.stringify(rows)}`);
  }
}
