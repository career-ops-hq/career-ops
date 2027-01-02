// Regression: the allocator must count every tracker row set-status.mjs reads.
//
// set-status.mjs, followup-cadence.mjs and close-stale.mjs parse the tracker
// with { allowTabs: true, allowIndentation: true }, so an indented row or one
// whose cells are tab-separated is a live application they read and update.
// reserve-report-num.mjs parsed the tracker without those options and skipped
// such rows. A hand-added row (no report file) with #N in either shape was
// invisible to it, so it could hand out N again, and merge-tracker.mjs, which
// skips the same shapes, then added a second row #N.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { reserveReportNumbers, releaseReportNumbers } from '../reserve-report-num.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const HEADER = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|------|---------|------|-------|--------|-----|--------|-------|\n';
const FIRST = '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [001](reports/001-acme-2026-12-01.md) | |';

async function reserveWith(rows, then = () => {}, header = HEADER) {
  const dir = mkdtempSync(join(tmpdir(), 'rrn-shapes-'));
  mkdirSync(join(dir, 'reports'), { recursive: true });
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data/applications.md'), header + [FIRST, ...rows].join('\n') + '\n');
  writeFileSync(join(dir, 'reports/001-acme-2026-12-01.md'), '# x\n');
  // Explicit paths, so a developer's CAREER_OPS_* overrides cannot feed the count.
  const options = {
    rootDir: dir,
    reportsDir: join(dir, 'reports'),
    trackerPath: join(dir, 'data/applications.md'),
    batchStateFile: join(dir, 'batch', 'batch-state.tsv'),
  };
  const saved = process.env.CAREER_OPS_FOLLOWUPS;
  delete process.env.CAREER_OPS_FOLLOWUPS;
  try {
    const nums = await reserveReportNumbers(1, options);
    await releaseReportNumbers(nums, options);
    then(dir, nums[0]);
    return nums[0];
  } finally {
    if (saved !== undefined) process.env.CAREER_OPS_FOLLOWUPS = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a plain pipe row keeps its number (control)', async () => {
  assert.equal(await reserveWith(['| 2 | 2026-12-02 | Beta | Engineer | N/A | Applied | ❌ | — | |']), 3);
});

test('an indented row keeps its number', async () => {
  assert.equal(await reserveWith(['  | 2 | 2026-12-02 | Beta | Engineer | N/A | Applied | ❌ | — | |']), 3);
});

test('a row with tab-separated cells keeps its number', async () => {
  assert.equal(await reserveWith(['|2\t2026-12-02\tBeta\tEngineer\tN/A\tApplied\t❌\t—\t|']), 3);
});

test('a report linked only from a tab-separated row keeps its number', async () => {
  assert.equal(
    await reserveWith(['|2\t2026-12-02\tBeta\tEngineer\t4.1/5\tApplied\t❌\t[005](reports/005-beta-2026-12-02.md)\t|']),
    6,
  );
});

// A row can name a report whose file is gone. merge-tracker.mjs still reads that
// number, and an addition with the same number at the same company updates the
// row whatever its title. When the number was handed out again, the next job at
// that company replaced the old one. So these go through the real merge.
const jobRow = (report, notes) =>
  `| 2 | 2026-12-02 | Beta | Accountant | 4.5/5 | Evaluated | ❌ | ${report} | ${notes} |`;

function mergeNewJobAtBeta(dir, num) {
  const id = String(num).padStart(3, '0');
  const report = `reports/${id}-beta-2026-12-12.md`;
  writeFileSync(join(dir, report), '# Beta\n');
  mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
  writeFileSync(join(dir, 'batch', 'tracker-additions', `${id}-beta.tsv`),
    'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
    + `${num}\t2026-12-12\tBeta\tEngineer\tEvaluated\t4.0/5\t❌\t[${id}](${report})\tnew job\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const result = spawnSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], {
    cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_BATCH_STATE: join(dir, 'batch', 'batch-state.tsv') },
  });
  assert.equal(result.status, 0, describeSpawn(result, '\n'));
  const tracker = readFileSync(join(dir, 'data/applications.md'), 'utf-8');
  const roles = tracker.split('\n').filter(line => line.includes('| Beta |')).map(line => line.split('|')[4].trim());
  assert.deepEqual(roles.sort(), ['Accountant', 'Engineer'], tracker);
}

const LOST_REPORT_ROWS = {
  'a bare [003] in Report': ['[003]', ''],
  'a [003] linked to a file with no number in Report': ['[003](reports/beta.md)', ''],
  'a report link in Notes': ['—', 'see [003](reports/003-beta-2026-12-02.md)'],
  'a report link in Notes beside an unnumbered one in Report':
    ['[report](reports/001-acme-2026-12-01.md)', 'see [003](reports/003-beta-2026-12-02.md)'],
  'a Notes link whose file name has no number': ['—', 'see [003](reports/beta.md)'],
  'a "Report:" field in Notes': ['—', 'Report: [evaluation](003-beta-2026-12-02.md).'],
};

for (const [shape, [report, notes]] of Object.entries(LOST_REPORT_ROWS)) {
  test(`${shape} keeps its number, and a new job there gets its own row`, async () => {
    assert.equal(await reserveWith([jobRow(report, notes)], mergeNewJobAtBeta), 4);
  });
}

test('an unnumbered report link in Notes keeps its number', async () => {
  assert.equal(await reserveWith([jobRow('—', 'see [report](reports/003-beta-2026-12-02.md)')]), 4);
});

for (const [what, [report, notes]] of Object.entries({
  'a scan digest linked in Notes': ['—', 'found in [the scan](../reports/2026-12-02.md)'],
  'a scan digest linked by its year in Notes': ['—', 'found in [2026](reports/2026-12-02.md)'],
  'a heading in a scan digest linked by its year in Notes': ['—', 'found in [2026](reports/2026-12-02.md#remote)'],
  'a scan digest in a "Report:" field in Notes': ['—', 'Report: [scan](2026-12-02.md).'],
  'a numbered web link in Report': ['[2026](https://beta.example.test/reports/annual)', ''],
  'a numbered web link in Notes': ['—', 'see [2026](https://beta.example.test/reports/annual)'],
})) {
  test(`${what} is not report 2026`, async () => {
    assert.equal(await reserveWith([jobRow(report, notes)]), 3);
  });
}

test('a bracketed number too large to be a report does not stop the reservation', async () => {
  assert.equal(await reserveWith([jobRow('[99999999999999999999]', '')]), 3);
});

// A row typed without its last cell. The shared parser refuses it, but
// merge-tracker.mjs can match it, so its numbers have to stay taken too. Row 3
// makes 004, which only the short row names, the next number to be handed out.
const URL_HEADER = HEADER.replace('Notes |', 'Notes | URL |').replace('-------|\n', '-------|-----|\n');
const THIRD = '| 3 | 2026-12-03 | Gamma | Engineer | N/A | Applied | ❌ | — | | |';
const shortRow = (...cells) => `| 2 | 2026-12-02 | Beta | Accountant | ${cells.join(' | ')} |`;
const LINK = '[004](reports/004-beta-2026-12-02.md)';

for (const [shape, row, header] of [
  ['no Notes cell and a bare [004]', shortRow('4.5/5', 'Evaluated', '❌', '[004]')],
  ['no Notes cell and a report link', shortRow('4.5/5', 'Evaluated', '❌', LINK)],
  ['no Notes cell and no status', shortRow('4.5/5', '—', '❌', '[004]')],
  ['no URL cell', shortRow('4.5/5', 'Evaluated', '❌', LINK, 'good team'), URL_HEADER],
  ['no URL cell and the report named in Notes',
    shortRow('4.5/5', 'Evaluated', '❌', '—', 'Report: [evaluation](reports/004-beta-2026-12-02.md)'), URL_HEADER],
  ['no Notes cell and a scan digest beside its report',
    shortRow('4.5/5', 'Evaluated', '❌', '[004], from [the scan](reports/2026-12-02.md)')],
  ['no Notes cell, below the table', `\n${shortRow('4.5/5', 'Evaluated', '❌', LINK)}`],
  ['no URL cell and a scan digest in the title of its report link',
    shortRow('4.5/5', 'Evaluated', '❌', '—', '[004](reports/004-beta-2026-12-02.md "from reports/2026-12-02.md")'), URL_HEADER],
  ['no Notes cell and no date, below the table',
    `\n${shortRow('4.5/5', 'Evaluated', '❌', '[004]').replace('2026-12-02', '—')}`],
  ['no URL cell, no status and the report in Notes, below the table',
    `\n${shortRow('4.5/5', '', '❌', '—', `see ${LINK}`)}`, URL_HEADER],
]) {
  test(`a row with ${shape} keeps its number, and a new job there gets its own row`, async () => {
    assert.equal(await reserveWith([THIRD, row], mergeNewJobAtBeta, header), 5);
  });
}

for (const [shape, row, header] of [
  ['neither a Notes nor a URL cell', shortRow('4.5/5', '—', '❌', '[004]'), URL_HEADER],
  ['a cell missing in the middle', shortRow('Evaluated', '❌', '[004]', 'good team')],
  ['two cells missing in the middle', shortRow('Evaluated', '[004]', 'good team')],
  ['no Notes cell and no closing pipe', shortRow('4.5/5', '—', '❌', '[004]').slice(0, -2)],
  ['no Notes cell, indented', `  ${shortRow('4.5/5', 'Evaluated', '❌', '[004]')}`],
  ['no Notes cell, separated by tabs', '|2\t2026-12-02\tBeta\tAccountant\t4.5/5\tEvaluated\t❌\t[004]|'],
]) {
  test(`a row with ${shape} keeps its number`, async () => {
    assert.equal(await reserveWith([THIRD, row], undefined, header), 5);
  });
}

for (const [where, notes] of [
  ['its report link in the place of Notes', LINK],
  ['its report named in Notes', `see ${LINK}`],
]) {
  test(`a row with no URL cell and ${where} keeps its number in a tracker whose Status comes after Report`, async () => {
    const header = '# Applications\n\n| # | Date | Company | Role | Score | PDF | Notes | Report | Status | URL |\n|---|---|---|---|---|---|---|---|---|---|\n';
    const third = '| 3 | 2026-12-03 | Gamma | Engineer | N/A | ❌ | | — | Applied | |';
    const row = `\n| 2 | 2026-12-02 | Beta | Accountant | 4.5/5 | ❌ | ${notes} | — | Evaluated |`;
    assert.equal(await reserveWith([third, row], mergeNewJobAtBeta, header), 5);
  });
}

const UNDATED = '| 2 | — | Beta | Accountant |';
for (const [shape, row, header] of [
  ['that ends at its Role', UNDATED],
  ['cut short right under the header', '', `${HEADER}${UNDATED}\n`],
  ['cut short in a tracker without a header', UNDATED, ''],
  ['cut short with a dot after its number', UNDATED.replace('2', '2.')],
  ['cut short with a word after its number', UNDATED.replace('2', '2 (old)')],
]) {
  test(`a row ${shape} keeps its own number`, async () => {
    assert.equal(await reserveWith([row], undefined, header), 3);
  });
}

for (const [what, row, expected, header] of [
  ['another table of numbers', '\n| 2026 | 12 | 5 | 3 | 2 | 1 | 0 | 0 |', 2],
  ['another table that starts with a year', '\n| Year | Sent | A | B | C | Notes |\n|---|---|---|---|---|---|\n| 2026 | 12 | 5 | 3 | 2 | best year |', 2],
  ['another table that starts with a date', '\n| 2026-12-03 | 2026-12-04 | call | 30m | Ann | went well |', 2],
  ['another table with an ID and a date', '\n| 10234 | 2026-12-04 | Beta | recruiter |', 2],
  ['another dated table that ends where Status is', '\n| 10234 | 2026-12-04 | Beta | recruiter | 5 | contacted |', 2],
  ['another dated table that ends where Status is, without a closing pipe',
    '\n| 10234 | 2026-12-04 | Beta | recruiter | 5 | contacted', 2],
  ['another table with a scan digest in the place of Report',
    '\n| 10234 | call | Beta | Ann | 5 | done | x | [2026](reports/2026-12-02.md) |', 2],
  ['another dated table as wide as the tracker', '\n| 10234 | 2026-12-04 | Beta | recruiter | 5 | contacted | mail | yes |', 2],
  ['another table with a year and a numbered web link', '\n| 2026 | [12](https://beta.example.test/list) | done |', 2],
  ['another table with an ID and a number in brackets', '\n| 10234 | Beta | [1] |', 2],
  ['a line that is no table row', '2026 | 2026-12-02 | Beta | Accountant | 4.5/5 | Evaluated | ❌ | [2026] |', 2],
  ['a web link in a short row', shortRow('4.5/5', 'Evaluated', '❌', '[2026](https://beta.example.test/reports/annual)'), 3],
  ['a number in the role of a short row', shortRow('4.5/5', 'Applied').replace('Accountant', 'Accountant [2026]'), 3],
  ['a scan digest in the Notes of a row without a URL cell',
    shortRow('4.5/5', 'Evaluated', '❌', '—', 'found in [2026](reports/2026-12-02.md)'), 3, URL_HEADER],
  ['a scan digest in the Notes of a row without a Score cell',
    shortRow('Evaluated', '❌', '—', 'found in [2026](reports/2026-12-02.md)'), 3],
  ['a scan digest as the Report of a row without a Score cell',
    shortRow('Evaluated', '❌', '[2026](reports/2026-12-02.md)', 'good team'), 3],
  ['a report number in a short row that is too large', shortRow('4.5/5', 'Evaluated', '❌', '[99999999999999999999]'), 3],
  ['a row number in a short row that is too large', '| 99999999999999999999 | 2026-12-02 | Beta | Accountant |', 2],
]) {
  test(`${what} does not move the numbering`, async () => {
    assert.equal(await reserveWith([row], undefined, header), expected);
  });
}
