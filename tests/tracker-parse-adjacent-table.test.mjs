// tests/tracker-parse-adjacent-table.test.mjs
//
// A tracker file can hold more than one table, and the row boundary between them
// is structural: a separator row can only sit under a header, so a table line
// followed by one starts another table whatever its labels say. Requiring the
// header's labels to resolve as the tracker schema meant an example pasted under
// the tracker whose header renamed a column (`Example rating` for `Score`) did
// not end the table: its rows were read as applications of the tracker above it,
// and a reader that counts rows, or merges one, then acts on the example
// (coderabbit Major on #10432, #10433 and #10434).
import { pass, fail } from './helpers.mjs';
import { trackerRowLines, resolveTrackerTable } from '../tracker-parse.mjs';

console.log('\ntracker-parse.mjs — the table ends where the next one starts');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|';
const RENAMED = '| # | Date | Company | Role | Example rating | Status | PDF | Report | Notes |';
const live = '| 1 | 2026-09-01 | Acme Corp | Fullstack Engineer | 4.0/5 | Evaluated | ✅ | [1](reports/1.md) |  |';
const example = '| 9 | 2026-09-09 | Acme Corp | Fullstack Engineer | 9.9/5 | Evaluated | ✅ | — |  |';

{
  const lines = ['# Applications Tracker', '', HEADER, SEP, live, RENAMED, SEP, example, ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.endIdx === 5 && rows.length === 1 && rows[0] === live) {
    pass('a table whose header renames a column ends the tracker instead of joining it');
  } else {
    fail(`the adjacent table joined the tracker: endIdx=${table && table.endIdx} rows=${JSON.stringify(rows)}`);
  }
}

// The row that introduces the next table is a header, so it is not a tracker row
// even when it is the only thing between the two separators.
{
  const lines = ['# Applications Tracker', '', HEADER, SEP, live, '', RENAMED, SEP, example, ''];
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (rows.length === 1 && rows[0] === live) {
    pass('a blank line between the tables keeps them apart too');
  } else {
    fail(`the example table below a blank line was read as rows: ${JSON.stringify(rows)}`);
  }
}

// A separator row pasted into the middle of the tracker does not end it: the line
// above it is an application row, not the next table's header, and everything
// after the stray separator is still the tracker's (coderabbit Minor on #10433).
{
  const row1 = '| 1 | 2026-09-01 | Acme Corp | Fullstack Engineer | 4.0/5 | Evaluated | ✅ | [1](reports/1.md) |  |';
  const row2 = '| 2 | 2026-09-02 | Beta Ltd | Fullstack Engineer | 3.9/5 | Applied | ✅ | [2](reports/2.md) |  |';
  const row3 = '| 3 | 2026-09-03 | Gamma Inc | Fullstack Engineer | 3.8/5 | Applied | ✅ | [3](reports/3.md) |  |';
  const lines = ['# Applications Tracker', '', HEADER, SEP, row1, row2, SEP, row3, ''];
  // The stray separator itself stays in the slice; the readers skip it because it
  // does not parse as a row. What must not happen is losing the rows around it.
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true }).filter((l) => !l.includes('|---'));
  if (rows.length === 3 && rows[0] === row1 && rows[1] === row2 && rows[2] === row3) {
    pass('a separator row inside the table does not drop the rows around it');
  } else {
    fail(`a stray separator row cut the table: ${JSON.stringify(rows)}`);
  }
}
