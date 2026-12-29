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
import { trackerRowLines, resolveTrackerTable, resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';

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

// A table pasted under the tracker whose header starts with digits is still a
// header: `parseTrackerRow` accepts it (it only needs a number cell `parseInt`
// takes), so the boundary check used to let it and its rows join the tracker -
// an adjacent quarter table was counted as applications, and the report-link
// repair could rewrite one of its cells (coderabbit Major on #10433).
{
  const quarters = '| 2026 | Jan | Feb | Mar | Apr | May | Jun | Jul | Aug |';
  const lines = ['# Applications Tracker', '', HEADER, SEP, live, quarters, SEP, '| 2025 | 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 |', ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.endIdx === 5 && rows.length === 1 && rows[0] === live) {
    pass('a numeric header below the tracker ends it instead of joining it');
  } else {
    fail(`a numeric-header table joined the tracker: endIdx=${table && table.endIdx} rows=${JSON.stringify(rows)}`);
  }
}

// The same for a header whose first cell merely starts with digits.
{
  const target = '| 2026 target | Date | Company | Role | Salary | Status | PDF | Report | Notes |';
  const lines = ['# Applications Tracker', '', HEADER, SEP, live, target, SEP, '| 2025 | 10 | 20 | 30 | 40 | 50 | ✅ | — | x |', ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.endIdx === 5 && rows.length === 1 && rows[0] === live) {
    pass('a header that starts with digits is not an application row');
  } else {
    fail(`a "2026 target" header joined the tracker: endIdx=${table && table.endIdx} rows=${JSON.stringify(rows)}`);
  }
}

// The evidence rule must not cost a row that carries it: a row with a plain
// number and a date still keeps the scan going past a separator under it.
{
  const row1 = '| 1 | 2026-09-01 | Acme Corp | Fullstack Engineer | 4.0/5 | Evaluated | ✅ | [1](reports/1.md) |  |';
  const row2 = '| 2 | 2026-09-02 | Beta Ltd | Fullstack Engineer | 3.9/5 | Applied | ✅ | [2](reports/2.md) |  |';
  const lines = ['# Applications Tracker', '', HEADER, SEP, row1, SEP, row2, ''];
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true }).filter((l) => !l.includes('|---'));
  if (rows.length === 2 && rows[0] === row1 && rows[1] === row2) {
    pass('an application row with a number and a date still crosses a stray separator');
  } else {
    fail(`an application row before a stray separator was dropped: ${JSON.stringify(rows)}`);
  }
}

// A complete tab-separated table pasted above the tracker does not win on row
// count: the tracker is written with pipes, and three example rows beat two live
// ones, after which dedup merged inside the example while the live duplicates
// went unprocessed (coderabbit Major on #10432).
{
  const tsvHeader = '| #\tDate\tCompany\tRole\tScore\tStatus\tPDF\tReport\tNotes |';
  const tsvRow = (n) => `| ${n}\t2026-01-0${n}\tExampleCo\tCoordinator\t9.${n}/5\tHired\t✅\t—\texample |`;
  const lines = ['# Applications Tracker', '', tsvHeader, SEP, tsvRow(7), tsvRow(8), tsvRow(9), '', HEADER, SEP, live, ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.headerIdx === 8 && rows.length === 1 && rows[0] === live) {
    pass('a tab-separated example above the tracker does not outrank it on row count');
  } else {
    fail(`the TSV example was selected: headerIdx=${table && table.headerIdx} rows=${JSON.stringify(rows)}`);
  }
}

// The layout preference must not lose a tracker that is written in tabs: with no
// pipe table in the file, the tab-separated one is still the tracker.
{
  const tsvHeader = '| #\tDate\tCompany\tRole\tScore\tStatus\tPDF\tReport\tNotes |';
  const tsvRow = (n) => `| ${n}\t2026-01-0${n}\tExampleCo\tCoordinator\t9.${n}/5\tHired\t✅\t—\texample |`;
  const lines = ['# Applications Tracker', '', tsvHeader, SEP, tsvRow(1), ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.headerIdx === 2 && rows.length === 1 && rows[0] === tsvRow(1)) {
    pass('a tracker written in tabs is still the tracker when nothing else is');
  } else {
    fail(`a tab-only tracker was not selected: headerIdx=${table && table.headerIdx} rows=${JSON.stringify(rows)}`);
  }
}

// The evidence rule must not depend on one date format. A tracker written with
// `15/07/2026` dates had a row followed by a stray separator read as the next
// table's header, and the whole table stopped resolving - every caller of
// trackerRowLines then got every line in the file (maintainer review on #10433).
{
  const ukRow = (n, date) => `| ${n} | ${date} | Acme Corp | Fullstack Engineer | 4.0/5 | Evaluated | ✅ | [${n}](reports/${n}.md) |  |`;
  const row1 = ukRow(1, '15/07/2026');
  const row2 = ukRow(2, '16/07/2026');
  const lines = ['# Applications Tracker', '', HEADER, SEP, row1, SEP, row2, ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true }).filter((l) => !l.includes('|---'));
  if (table && rows.length === 2 && rows[0] === row1 && rows[1] === row2) {
    pass('a row dated 15/07/2026 is an application row, not the next table header');
  } else {
    fail(`a non-ISO date row broke the table: table=${table ? table.headerIdx : null} rows=${JSON.stringify(rows)}`);
  }
}

// A header is still a header whatever the tracker's date format.
{
  const ukRow = (n, date) => `| ${n} | ${date} | Acme Corp | Fullstack Engineer | 4.0/5 | Evaluated | ✅ | [${n}](reports/${n}.md) |  |`;
  const quarters = '| 2026 | Jan | Feb | Mar | Apr | May | Jun | Jul | Aug |';
  const lines = ['# Applications Tracker', '', HEADER, SEP, ukRow(1, '15/07/2026'), quarters, SEP, '| 2025 | 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 |', ''];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true });
  if (table && table.endIdx === 5 && rows.length === 1) {
    pass('a numeric header still ends a tracker written with non-ISO dates');
  } else {
    fail(`a numeric header joined a non-ISO tracker: endIdx=${table && table.endIdx} rows=${JSON.stringify(rows)}`);
  }
}

// ── a pipe header with tab padding is a pipe table ──
{
  // Ranking on the presence of a tab made a tab-padded pipe header a tab table,
  // so a one-row example outranked the two-row tracker and the example's rows
  // became the applications (coderabbit on #10426).
  const SEP = '|---|---|---|---|---|---|---|---|';
  const lines = [
    '# Applications Tracker', '',
    '| # | Company | Role | Score | Status | PDF | Report | Notes |', SEP,
    '| 9 | Example | Eng | 9/9 | Evaluated | ❌ | [9](z) | ex |', '',
    '|\t# | Company | Role | Score | Status | PDF | Report | Notes |', SEP,
    '| 1 | Acme | Eng | 4/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 2 | Globex | Eng | 4/5 | Evaluated | ❌ | [2](y) | fit |', '',
  ];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true }).filter(l => !l.includes('---'));
  if (table?.headerIdx === 6 && rows.length === 2) pass('a tab-padded pipe header does not outrank the tracker');
  else fail(`tab-padded header: headerIdx=${table?.headerIdx} rows=${rows.length}, want 6 and 2 (the example was selected)`);
}

// ── the example above must not supply the column map ──
{
  // With flexible layout options on, the first line whose labels resolved used
  // to win, so an indented example that ordered Status before Score supplied the
  // map and the live row was read with the two cells swapped (coderabbit on
  // #10434).
  const SEP = '|---|---|---|---|---|---|---|';
  const lines = [
    '# Applications Tracker', '',
    '    | # | Date | Company | Role | Status | Score | PDF | Report | Notes |',
    '    |---|---|---|---|---|---|---|---|---|',
    '    | 9 | 2026-05-01 | Example | Role | Rejected | 1.0/5 | ❌ | [9](z) | ex |', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', SEP,
    '| 1 | 2026-06-01 | Acme | Eng | 4.2/5 | Applied | ❌ | [1](x) | fit |',
  ];
  const opts = { allowLegacyHeader: true, allowTabs: true, allowIndentation: true };
  const map = resolveColumns(lines, opts);
  const row = parseTrackerRow(lines[8], map, opts);
  if (row && row.status === 'Applied' && row.score === '4.2/5') pass('an indented example does not supply the column map');
  else fail(`example map: status=${row && row.status} score=${row && row.score}, want Applied and 4.2/5`);
}

// ── a bare year is not a date; a named month is ──
{
  // `2026` matched the date evidence, so a pasted table's header counted as an
  // application row and the tracker swallowed the table under it (maintainer
  // review on #10426). A named month is a date and was not matched at all.
  const lines = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-06-01 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 2026 | FY 2026 | | | | | | | |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 9 | 2026-07-01 | Pasted | Eng | 4/5 | Evaluated | ❌ | [9](z) | pasted |',
  ];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  if (table?.endIdx === 3) pass('bare year: the tracker stops before the pasted header');
  else fail(`bare year: endIdx=${table?.endIdx}, want 3 (the pasted header counted as a row)`);

  // Each form is tested on its own, with a separator right after it: a row
  // followed by a stray separator is read as the next table's header unless the
  // date in it is evidence that it is a row, so this is the only shape that
  // exercises the named-month alternatives at all (coderabbit on #10434).
  for (const [form, dateCell] of [['Jul 15, 2026', 'Jul 15, 2026'], ['15 Jul 2026', '15 Jul 2026']]) {
    const named = [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      `| 1 | ${dateCell} | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |`,
      '|---|---|---|---|---|---|---|---|---|',
      '| 2 | 2026-07-02 | Globex | Eng | 4/5 | Evaluated | ❌ | [2](y) | fit |',
    ];
    const rows = trackerRowLines(named, { allowTabs: true, allowIndentation: true })
      .filter((line) => !line.includes('---'));
    const table2 = resolveTrackerTable(named, { allowTabs: true, allowIndentation: true });
    if (table2?.endIdx === 5 && rows.length === 2) pass(`named month ${form}: both applications stay in the table`);
    else fail(`named month ${form}: endIdx=${table2?.endIdx} rows=${JSON.stringify(rows)}, want 5 and 2 rows (a named month read as a header)`);
  }
}

// ── with no date column, a header that starts with a year is not a row ──
{
  const lines = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 2026 | FY 2026 | | | | | | |',
    '|---|---|---|---|---|---|---|---|',
    '| 9 | Pasted | Eng | 4/5 | Evaluated | ❌ | [9](z) | pasted |',
  ];
  const table = resolveTrackerTable(lines, { allowTabs: true, allowIndentation: true });
  if (table?.endIdx === 3) pass('no date column: the pasted header ends the tracker');
  else fail(`no date column: endIdx=${table?.endIdx}, want 3`);

  // A four-digit row number is an application number, not a year: a tracker
  // that has been running a while really does reach #1000, and the row after it
  // carries a score, a status and a report link that no header has (coderabbit
  // on #10434).
  const long = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 1000 | Globex | Eng | 4/5 | Evaluated | ❌ | [1000](y) | fit |',
    '|---|---|---|---|---|---|---|---|',
    '| 1001 | Initech | Eng | 4/5 | Evaluated | ❌ | [1001](z) | fit |',
  ];
  const longRows = trackerRowLines(long, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  if (longRows.length === 3) pass('no date column: #1000 stays an application row');
  else fail(`no date column: rows=${JSON.stringify(longRows)}, want 3 (a four-digit application number read as a header)`);

  // The other half of the same rule: a header whose number cell is a year is a
  // header whatever its other cells say. `Jan`/`Feb`, `Salary`/`Bonus` and
  // `Year 2026` are all labels, and no list of them can be complete, so the year
  // is what decides (coderabbit on #10426, #10432, #10433 and #10434).
  for (const [name, header] of [
    ['month labels', '| 2026 | Jan | Feb | Mar | Apr | May | Jun | Jul |'],
    ['arbitrary labels', '| 2026 | Salary | Bonus | | | | | |'],
    ['a year label', '| 2026 | Year 2026 | | | | | | |'],
  ]) {
    const pasted = [
      '| # | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|',
      '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
      header,
      '|---|---|---|---|---|---|---|---|',
      '| 2027 | Pasted | Eng | 9.9/5 | Evaluated | ❌ | [2027](z) | fit |',
    ];
    const pastedRows = trackerRowLines(pasted, { allowTabs: true, allowIndentation: true })
      .filter((line) => !line.includes('---'));
    const pastedTable = resolveTrackerTable(pasted, { allowTabs: true, allowIndentation: true });
    if (pastedTable?.endIdx === 3 && pastedRows.length === 1) pass(`no date column: a header of ${name} ends the tracker`);
    else fail(`no date column: ${name}: endIdx=${pastedTable?.endIdx} rows=${JSON.stringify(pastedRows)}, want 3 and 1 row`);
  }

  // And the row the label check would have swallowed: a sparse real row whose
  // company and role begin with month names.
  const sparse = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1000 | MarshMcLennan | Junior | — | — | ❌ | — | — |',
    '|---|---|---|---|---|---|---|---|',
    '| 1001 | Initech | Eng | 4/5 | Evaluated | ❌ | [1001](z) | fit |',
  ];
  const sparseRows = trackerRowLines(sparse, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  if (sparseRows.length === 2) pass('no date column: a sparse row whose cells start with month names stays a row');
  else fail(`no date column: rows=${JSON.stringify(sparseRows)}, want 2 (MarshMcLennan/Junior read as a header)`);

  // A year-shaped row number with a score of its own is a row: a tracker that
  // has run that long keeps its rows, stray separator or not (coderabbit on
  // #10426 and #10433).
  const yearRows = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1950 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1950](x) | fit |',
    '|---|---|---|---|---|---|---|---|',
    '| 1951 | Globex | Eng | 4/5 | Evaluated | ❌ | [1951](y) | fit |',
    '| 1952 | Initech | Eng | 4/5 | Evaluated | ❌ | [1952](z) | fit |',
  ];
  const yearKept = trackerRowLines(yearRows, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  if (yearKept.length === 3) pass('no date column: a year-numbered row with a score stays a row');
  else fail(`no date column: rows=${JSON.stringify(yearKept)}, want 3 (a year-shaped row number read as a header)`);

  // And the header shape that is not in the year range: every cell a label.
  const labelRow = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 1000 | Jan | Feb | Mar | Apr | May | Jun | Jul |',
    '|---|---|---|---|---|---|---|---|',
    '| 1001 | Pasted | Eng | 9.9/5 | Evaluated | ❌ | [1001](z) | fit |',
  ];
  const labelRows = trackerRowLines(labelRow, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  const labelTable = resolveTrackerTable(labelRow, { allowTabs: true, allowIndentation: true });
  if (labelTable?.endIdx === 3 && labelRows.length === 1) pass('no date column: a header of labels outside the year range ends the tracker');
  else fail(`no date column: endIdx=${labelTable?.endIdx} rows=${JSON.stringify(labelRows)}, want 3 and 1 row`);

  // The all-label test has to run before the score shortcut, or a bare number in
  // the score column of a header passes as a score (coderabbit on #10432).
  const bareNumberHeader = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 2024 | Jan | Feb | 2026 | Apr | May | Jun | Jul |',
    '|---|---|---|---|---|---|---|---|',
    '| 2025 | Pasted | Eng | 9.9/5 | Evaluated | ❌ | [2025](z) | fit |',
  ];
  const bareRows = trackerRowLines(bareNumberHeader, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  if (bareRows.length === 1) pass('no date column: a header with a bare number in the score column ends the tracker');
  else fail(`no date column: rows=${JSON.stringify(bareRows)}, want 1 (bare number read as a score)`);

  // Each score format on its own: the status and the report are placeholders, so
  // the score is the only evidence that can keep the row (coderabbit on #10426,
  // #10432, #10433 and #10434).
  for (const [name, score] of [
    ['bold', '**4.2/5**'],
    ['comma decimal', '4,2/5'],
    ['fullwidth', '４.２/５'],
    ['with a note', '4.2 (strong fit)'],
    ['bold with a note after it', '**4.2** (strong match)'],
    ['italic', '*4.2/5*'],
    ['bold italic', '***4.2/5***'],
    ['zero', '0/5'],
  ]) {
    const scored = [
      '| # | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|',
      `| 2024 | Beta | Eng | ${score} | — | ❌ | — | — |`,
      '|---|---|---|---|---|---|---|---|',
      '| 2025 | Globex | Eng | 4/5 | Evaluated | ❌ | [2025](y) | fit |',
    ];
    const scoredRows = trackerRowLines(scored, { allowTabs: true, allowIndentation: true })
      .filter((line) => !line.includes('---'));
    if (scoredRows.length === 2) pass(`no date column: a ${name} score is the only evidence and keeps the row`);
    else fail(`no date column: ${name} score: rows=${JSON.stringify(scoredRows)}, want 2`);
  }

  // A row with no score at all but a status and a report link is still a row
  // (coderabbit on #10434).
  const unscored = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 2024 | Beta | Eng | — | Evaluated | ❌ | [2024](y) | fit |',
    '|---|---|---|---|---|---|---|---|',
    '| 2025 | Globex | Eng | 4/5 | Evaluated | ❌ | [2025](z) | fit |',
  ];
  const unscoredRows = trackerRowLines(unscored, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  if (unscoredRows.length === 2) pass('no date column: an unscored year-shaped row with a status and a link stays a row');
  else fail(`no date column: rows=${JSON.stringify(unscoredRows)}, want 2 (a real row read as a year header)`);

  // A word in the Status column does not make a header a row: a header and a row
  // share that shape, and the link decides instead (coderabbit on #10432, #10433
  // and #10434).
  const wordStatus = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
    '| 2026 | Jan | Feb | — | Salary | May | Jun | Jul |',
    '|---|---|---|---|---|---|---|---|',
    '| 2027 | Pasted | Eng | 9.9/5 | Evaluated | ❌ | [2027](z) | fit |',
  ];
  const wordStatusRows = trackerRowLines(wordStatus, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  // A bolded label is still a label, and a header's own link (`[Report](docs.md)`)
  // is not a report link (coderabbit on #10432).
  for (const [name, header] of [
    ['bold labels', '| 2026 | **Jan** | **Feb** | **Mar** | **Apr** | **May** | **Jun** | **Jul** |'],
    ['a linked Report label', '| 2026 | Jan | Feb | Mar | Apr | May | [Report](docs.md) | Jul |'],
  ]) {
    const lines = [
      '| # | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|',
      '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](x) | fit |',
      header,
      '|---|---|---|---|---|---|---|---|',
      '| 2027 | Pasted | Eng | 9.9/5 | Evaluated | ❌ | [2027](z) | fit |',
    ];
    const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true })
      .filter((line) => !line.includes('---'));
    if (rows.length === 1) pass(`no date column: a header with ${name} ends the tracker`);
    else fail(`no date column: ${name}: rows=${JSON.stringify(rows)}, want 1`);
  }

  // A report link is row evidence whatever its label or emphasis says, while a
  // header's own link into docs is not (coderabbit on #10433).
  for (const [name, cell] of [
    ['a Report label', '[Report](reports/gone.md)'],
    ['a bold link', '**[2024](reports/gone.md)**'],
  ]) {
    const lines = [
      '| # | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|',
      '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](reports/1.md) | fit |',
      `| 2024 | Beta | Eng | — | Evaluated | ❌ | ${cell} | fit |`,
      '|---|---|---|---|---|---|---|---|',
      '| 2025 | Gamma | Eng | 4/5 | Evaluated | ❌ | [2025](reports/2025.md) | fit |',
    ];
    const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true })
      .filter((line) => !line.includes('---'));
    if (rows.length === 3) pass(`no date column: a report link with ${name} keeps the row`);
    else fail(`no date column: ${name}: rows=${rows.length}, want 3`);
  }

  if (wordStatusRows.length === 1) pass('no date column: a word in the Status column does not save a header');
  else fail(`no date column: rows=${JSON.stringify(wordStatusRows)}, want 1 (a header saved by its status cell)`);
}

// A bare year is a year, not a score: `| 2024 | Salary | Bonus | 2026 | Apr |
// ... |` is a pasted header whose score-column cell happens to be a four-digit
// year, and the score shortcut kept the header alive with the example row under
// it (coderabbit on #10426).
{
  const lines = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](reports/1.md) | fit |',
    '| 2024 | Salary | Bonus | 2026 | Apr | May | Jun | Jul |',
    '|---|---|---|---|---|---|---|---|',
    '| 2025 | Gamma | Eng | 4/5 | Evaluated | ❌ | [2025](reports/2025.md) | fit |',
  ];
  const rows = trackerRowLines(lines, { allowTabs: true, allowIndentation: true })
    .filter((line) => !line.includes('---'));
  if (rows.length === 1) pass('no date column: a bare year in the score column does not make a row');
  else fail(`no date column: bare year score: rows=${rows.length}, want 1`);
}
