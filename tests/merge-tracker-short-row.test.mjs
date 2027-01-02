// tests/merge-tracker-short-row.test.mjs: a tracker row with a cell missing.
//
// merge-tracker reads a row that is one cell short, because a row from before the
// URL column has to stay usable. It read such a row by position, so a row typed
// without its Notes cell had its job link in Notes and no URL. Another posting
// with the same company and title then took the row over: still Applied, now with
// the other job's date, score, report and link.
//
// Each case runs the real merge in its own folder.
import { pass, fail, NODE, ROOT, isolatedBatchStatePath, rmSync } from './helpers.mjs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { detectColumns, parseTrackerRow, restoreMissingCell } from '../tracker-parse.mjs';

console.log('\nmerge-tracker.mjs: a row with a cell missing');

const COLUMNS = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes', 'URL'];
const CELLS = {
  '#': '2', Date: '2026-12-02', Company: 'Beta', Role: 'Accountant', Score: '3.9/5', Status: 'Applied', PDF: '❌',
  Report: '[002](reports/002-beta-2026-12-02.md)', Notes: 'asked Sam', URL: 'https://jobs.example.com/beta/111',
};
const SAME = CELLS.URL;
const OTHER = 'https://jobs.example.com/beta/222';

const line = (cells) => `| ${cells.join(' | ')} |`;
const header = (columns) => `${line(columns)}\n|${columns.map(() => '---').join('|')}|`;
const rowWithout = (missing, { columns = COLUMNS, ...change } = {}) =>
  line(columns.filter((c) => c !== missing).map((c) => ({ ...CELLS, ...change })[c]));

function run({ row, before = '', after = '', columns = COLUMNS, url = null, reports = {}, flags = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-short-row-'));
  try {
    for (const d of ['data', 'reports', 'additions']) mkdirSync(join(dir, d));
    const tracker = join(dir, 'data', 'applications.md');
    writeFileSync(tracker, `# Applications Tracker\n\n${before}${header(columns)}\n${row}\n${after}`);
    for (const [name, posting] of Object.entries(reports)) writeFileSync(join(dir, 'reports', name), `# Report\n\n**URL:** ${posting}\n`);
    if (url) {
      writeFileSync(join(dir, 'reports', '004-beta-2026-12-12.md'), `# Report\n\n**URL:** ${url}\n`);
      writeFileSync(join(dir, 'additions', '4-beta.tsv'), [
        ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes'].join('\t'),
        ['4', '2026-12-12', 'Beta', 'Accountant', 'Evaluated', '4.5/5', '❌', '[004](reports/004-beta-2026-12-12.md)', 'second look'].join('\t'),
      ].join('\n') + '\n');
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
    const { stderr } = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs'), ...flags], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: join(dir, 'additions'), CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(join(dir, 'additions')) },
    });
    const lines = readFileSync(tracker, 'utf-8').split('\n');
    const colmap = detectColumns(lines);
    return { stderr, rows: lines.filter((l) => /^\| *\d/.test(l)), read: (l) => parseTrackerRow(l, colmap) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const check = (name, ok, detail) => (ok ? pass(name) : fail(`${name}\n     ${JSON.stringify(detail)}`));

// Another posting with the same title gets its own row, whichever cell is missing.
for (const missing of ['Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes']) {
  const row = rowWithout(missing);
  const { rows, read } = run({ row, url: OTHER });
  const added = rows.length === 2 ? read(rows[1]) : null;
  check(`no ${missing} cell: another posting is added and the row is left as it was`,
    rows[0] === row && added?.num === 4 && added.url === OTHER, rows);
}

// The same posting updates the row, and what the user typed stays in its column.
for (const missing of ['Date', 'Score', 'Status', 'PDF', 'Report', 'Notes']) {
  const { rows, read } = run({ row: rowWithout(missing), url: SAME });
  const row = rows.length === 1 ? read(rows[0]) : null;
  check(`no ${missing} cell: a new evaluation of the same posting updates the row, every value in its column`,
    row?.num === 2 && row.company === 'Beta' && row.role === 'Accountant' && row.status === (missing === 'Status' ? '' : 'Applied') && row.score === '4.5/5'
      && row.report.startsWith('[004]') && row.url === SAME && (missing === 'Notes' || row.notes.includes('asked Sam')), rows);
}

// With one of these missing, nothing tells which one it was. The row is left alone
// and named, also for its own posting.
const WITH_PLACE = ['#', 'Date', 'Company', 'Via', 'Role', 'Location', ...COLUMNS.slice(4)];
const NEXT = [...COLUMNS.slice(0, 6), 'Next step', ...COLUMNS.slice(6)];
const PLACE = { Via: 'Hays', Location: 'Leeds', 'Next step': 'call' };
for (const [missing, columns] of [['Company', COLUMNS], ['Role', COLUMNS], ['Next step', NEXT],
  ...['Company', 'Via', 'Role', 'Location'].map((c) => [c, WITH_PLACE])]) {
  for (const url of [SAME, OTHER]) {
    const row = rowWithout(missing, { columns, ...PLACE });
    const { rows, read, stderr } = run({ row, columns, url });
    check(`no ${missing} cell of ${columns.length}: the row is left as it was and named, ${url === SAME ? 'same' : 'another'} posting`,
      rows.length === 2 && rows[0] === row && read(rows[1])?.url === url && stderr.includes('has a cell missing') && stderr.includes(row), { rows, stderr });
  }
}
{
  const row = rowWithout('Role');
  const { rows } = run({ row, flags: ['--backfill-urls'] });
  check('backfill: a row whose missing cell is not clear is left as it was', rows[0] === row, rows);
}

// A user's own column after URL: the row is long enough to look complete.
{
  const columns = [...COLUMNS, 'Contact'];
  const row = rowWithout('Notes', { columns, Contact: 'Sam' });
  const other = run({ row, columns, url: OTHER });
  check('a column after URL: another posting is added', other.rows.length === 2 && other.rows[0] === row, other.rows);
  const same = run({ row, columns, url: SAME });
  check('a column after URL: an update leaves its cell where it belongs',
    same.rows.length === 1 && same.rows[0].endsWith('| Sam |') && same.read(same.rows[0])?.url === SAME, same.rows);
}

// A report typed as its number alone stays in Report.
for (const Report of ['[002]', '002']) {
  const { rows, read } = run({ row: rowWithout('Notes', { Report }), flags: ['--backfill-urls'] });
  const row = read(rows[0]);
  check(`no Notes cell, report ${Report}: backfill moves only the link`, row?.report === Report && row.notes === '' && row.url === SAME, rows);
}

// Without a URL column the title decides, as before, but the status stays.
{
  const columns = COLUMNS.filter((c) => c !== 'URL');
  const { rows, read } = run({ row: rowWithout('Score', { columns }), columns, url: OTHER });
  check('no URL column, no Score cell: an update keeps the status', rows.length === 1 && read(rows[0])?.status === 'Applied', rows);
}

// --backfill-urls: the gap is filled where it is, and a row from before the URL
// column gets its link from its report.
{
  const { rows, read } = run({ row: rowWithout('Score'), flags: ['--backfill-urls'] });
  const row = read(rows[0]);
  check('backfill: a row with no Score cell keeps every value in its column',
    row?.score === '' && row.status === 'Applied' && row.notes === 'asked Sam' && row.url === SAME, rows);
}
{
  const posting = 'https://jobs.example.com/beta/333';
  const note = 'https://beta.example.com';
  const { rows, read } = run({ row: rowWithout('URL', { Notes: note }), reports: { '002-beta-2026-12-02.md': posting }, flags: ['--backfill-urls'] });
  const row = read(rows[0]);
  check('backfill: a link in Notes stays a note when the report names the posting', row?.notes === note && row.url === posting, rows);
}

{
  const { rows, read } = run({ row: rowWithout('Notes'), flags: ['--backfill-urls'] });
  const row = read(rows[0]);
  check('backfill: a row with no Notes cell gets its link into the URL cell', row?.notes === '' && row.url === SAME, rows);
}

// An odd score never pushes the status out of Status, also where the cell after
// Status takes any text.
for (const score of ['8/10', 'TBD', 'B+', '~4/5', 'Skip']) {
  const columns = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'Notes'];
  const { rows, read } = run({ row: rowWithout('Notes', { columns, Score: score }), columns, url: OTHER });
  check(`Notes last and missing, score ${score}: an update keeps the status`, rows.length === 1 && read(rows[0])?.status === 'Applied', rows);
  const columns2 = [...columns, 'URL'];
  const filled = run({ row: rowWithout('URL', { columns: columns2, Score: score, Notes: '' }), columns: columns2, flags: ['--backfill-urls'] });
  const row = filled.read(filled.rows[0]);
  check(`URL missing, score ${score}: backfill keeps score and status`, row?.score === score && row.status === 'Applied', filled.rows);
}

const SHORT = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'Notes', 'URL'];
for (const [name, missing, columns, change] of [
  ['not evaluated yet', 'Notes', COLUMNS, { Score: 'TBD', PDF: '—', Report: '—' }],
  ['Notes right after Status', 'Notes', SHORT, {}],
  ['Notes right after Status, odd score', 'Notes', SHORT, { Score: '8/10' }],
  ['own column after Status', 'Notes', NEXT, { Score: 'TBD', 'Next step': '', PDF: '', Report: '' }],
  ['a status word as the score', 'Notes', COLUMNS, { Score: 'Hold', PDF: '—', Report: '—' }],
  ['a word in the PDF cell', 'Notes', COLUMNS, { PDF: 'yes' }],
]) {
  const row = rowWithout(missing, { columns, ...change });
  const same = run({ row, columns, url: SAME });
  const updated = same.rows.length === 1 ? same.read(same.rows[0]) : null;
  check(`no ${missing} cell, ${name}: an update keeps the status`, updated?.status === 'Applied' && updated.url === SAME, same.rows);
  const other = run({ row, columns, url: OTHER });
  check(`no ${missing} cell, ${name}: another posting is added`, other.rows.length === 2 && other.rows[0] === row, other.rows);
}
{
  const { rows, read } = run({ row: '| 2 | 2026-12-02 | Beta | Accountant | Applied |  |  |  |  |', url: OTHER });
  check('no Score cell and nothing after the status: an update keeps the status', rows.length === 1 && read(rows[0])?.status === 'Applied', rows);
}

// The number in the second column.
{
  const columns = ['Date', '#', ...COLUMNS.slice(2)];
  const unclear = rowWithout('Role', { columns });
  const { rows, stderr } = run({ row: unclear, columns, url: OTHER });
  check('# in the second column, no Role cell: the row is named', rows.includes(unclear) && stderr.includes('has a cell missing') && stderr.includes(unclear), { rows, stderr });
  const row = rowWithout('Date', { columns, '#': '4' });
  const other = run({ row, columns, url: OTHER });
  const numbers = other.rows.filter((l) => l !== row).map((l) => other.read(l)?.num);
  check('# in the second column, no Date cell: its number is not given to another job', other.rows.includes(row) && numbers.length === 1 && numbers[0] === 5, other.rows);
}

// A job link the user decorated is still the job link.
for (const url of [`**[Beta](${SAME})**`, `[Beta](${SAME}).`, `[Beta](${SAME})`]) {
  const row = rowWithout('Notes', { URL: url });
  const { rows } = run({ row, url: OTHER });
  check(`no Notes cell, job link typed as ${url}: another posting is added`, rows.length === 2 && rows[0] === row, rows);
}

// A copy of the row in a table above the tracker: the update goes to the tracker.
for (const [name, row] of [['a row with no Date cell', rowWithout('Date')], ['a complete row', rowWithout(null)]]) {
  const before = `${header(COLUMNS.slice(1).map((c) => `Old ${c}`))}\n${row}\n\n`;
  const { rows, read } = run({ row, before, url: SAME });
  check(`${name}, copied above the tracker: the copy stays and the tracker row is updated`,
    rows.length === 2 && rows[0] === row && read(rows[1])?.score === '4.5/5' && read(rows[1]).url === SAME, rows);
}

// A cell missing moves a value one column. A report or a job link typed in Notes is
// no sign of one when the Report or URL column isn't the next.
for (const [name, columns, change] of [
  ['a report link in Notes, left of it Report', ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'URL', 'PDF', 'Report', 'Notes', 'Contact'], { Report: 'pending', Notes: '[001](reports/001-old.md)' }],
  ['a link in Notes, left of it URL', ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'URL', 'Notes', 'Contact'], { URL: '—', Notes: 'https://example.com/team' }],
]) {
  const { rows, read } = run({ row: rowWithout('Contact', { columns, ...change }), columns, flags: ['--backfill-urls'] });
  const cells = { Report: read(rows[0])?.report, Notes: read(rows[0])?.notes };
  check(`no last cell, ${name}: backfill keeps both where they are`, cells.Notes === change.Notes && (!change.Report || cells.Report === change.Report), rows);
}

// A placeholder row with no closing pipe is not the end of the tracker.
{
  const row = rowWithout('Notes');
  const { rows } = run({ row: `| ${COLUMNS.map(() => '-').join(' | ')}\n${row}`, url: OTHER });
  check('no Notes cell, below a row of single dashes: another posting is added', rows.length === 2 && rows.includes(row), rows);
}

// A divider inside the tracker: the row above it is still the tracker's.
{
  const row = rowWithout('Notes');
  const { rows } = run({ row, after: `|${'---|'.repeat(10)}\n`, url: OTHER });
  check('no Notes cell, right above a divider: another posting is added', rows.length === 2 && rows.includes(row), rows);
}

// A score or a date typed in another way doesn't decide which cell is missing.
for (const [missing, change] of [
  ['Status', { Score: '8/10' }], ['Role', { Date: '02/12/2026' }], ['Role', { Date: '2026-12-02' }],
]) {
  const row = rowWithout(missing, change);
  const { rows, stderr } = run({ row, flags: ['--backfill-urls'] });
  check(`no ${missing} cell and ${Object.entries(change)[0].join(' ')}: backfill leaves the row as it was and names it`,
    rows.length === 1 && rows[0] === row && stderr.includes(row), { rows, stderr });
}

// A status in the user's own words stays, and digits can be a company's name.
{
  const columns = COLUMNS.filter((c) => c !== 'URL');
  const own = run({ row: rowWithout('Score', { columns, Status: 'Applied (via Sam)', Report: '', Notes: '' }), columns, url: SAME });
  check('no Score cell and a status with a remark: an update keeps the status', own.rows.length === 1 && own.read(own.rows[0])?.status === 'Applied (via Sam)', own.rows);
  for (const name of ['37', '7-11']) {
    const { rows, read } = run({ row: rowWithout('Date', { Company: name }), flags: ['--backfill-urls'] });
    check(`no Date cell and the company ${name}: backfill keeps the name in Company`, read(rows[0])?.company === name && read(rows[0]).role === 'Accountant', rows);
  }
}

// An archived copy of the row below the tracker, in a table without a Notes column.
{
  const row = rowWithout('Notes');
  const after = `\n## Archive\n\n${header(COLUMNS.filter((c) => c !== 'Notes'))}\n${row}\n`;
  const other = run({ row, after, url: OTHER });
  check('no Notes cell, with an archived copy: another posting is added', other.rows.length === 3 && other.rows.filter((l) => l === row).length === 2, other.rows);
  const same = run({ row, after, url: SAME });
  const updated = same.read(same.rows[0]);
  check('no Notes cell, with an archived copy: the same posting updates the tracker row only',
    same.rows.length === 2 && updated?.status === 'Applied' && updated.score === '4.5/5' && updated.url === SAME && same.rows[1] === row, same.rows);
}

// A status word as the score, next to a known status, is no sign of a missing cell.
{
  const columns = ['#', 'Date', 'Company', 'Role', 'Status', 'URL', 'Score', 'Notes'];
  const { rows, read } = run({ row: rowWithout('Notes', { columns, Score: 'Hold' }), columns, flags: ['--backfill-urls'] });
  const row = read(rows[0]);
  check('no Notes cell at the end and Hold as the score: backfill keeps it in Score', row?.score === 'Hold' && row.notes === '' && row.status === 'Applied', rows);
}

// The separator of the next table can leave out its outer pipes.
for (const [name, open, close] of [['both outer pipes', '|', '|'], ['no closing pipe', '|', ''], ['no outer pipes', '', '']]) {
  const columns = COLUMNS.filter((c) => c !== 'Date');
  const archived = rowWithout('Date', { '#': '1' });
  const after = `\n## Archive\n\n${line(columns)}\n${open}${columns.map(() => '---').join('|')}${close}\n${archived}\n`;
  const { rows, read } = run({ row: rowWithout(null, { Company: 'Gamma', URL: 'https://jobs.example.com/gamma/9' }), after, url: SAME });
  check(`an archive table whose separator has ${name}: its row stays as it was`, rows.length === 3 && rows[2] === archived && read(rows[1])?.num === 4, rows);
}

// Another table in the file has its own columns. None of its rows is short.
{
  const archive = '| 1 | 2025-12-02 | Gamma | 3.9/5 | Applied | ❌ | [001](reports/001-gamma.md) | old one | https://jobs.example.com/gamma/1 |';
  const after = `\n## Archive\n\n${header(['#', 'Date', 'Company', 'Score', 'Status', 'PDF', 'Report', 'Notes', 'Link'])}\n${archive}\n`;
  const { rows, stderr } = run({ row: rowWithout(null), after, url: OTHER });
  check('a row of another table is not named as short', rows.includes(archive) && !stderr.includes('cell missing'), { rows, stderr });
}

// Rows that only miss the last cell are read as typed, also with an odd value.
{
  const colmap = detectColumns([line(COLUMNS)]);
  const typed = [
    ['a plain row', {}],
    ['a score in words', { Score: 'TBD' }],
    ['a report number with no link', { Report: '[002]', Notes: '' }],
    ['a report in words', { Report: 'pending', Notes: '' }],
    ['an odd score and an odd date', { Score: '8/10', Date: '02/12/2026' }],
    ['a date in another order', { Date: '02/12/2026' }],
    ['a note with a link in it', { Notes: 'see [their site](https://beta.example.com) first' }],
    ['a PDF cell in words', { PDF: 'yes' }],
  ];
  for (const [name, change] of typed) {
    const row = rowWithout('URL', change);
    const parts = row.split('|').map((s) => s.trim());
    check(`only the last cell missing: ${name} is read as typed`, restoreMissingCell(parts, row, colmap) === parts, restoreMissingCell(parts, row, colmap));
  }
  const full = rowWithout(null);
  const parts = full.split('|').map((s) => s.trim());
  check('a complete row is read as typed', restoreMissingCell(parts, full, colmap) === parts, parts);
}
