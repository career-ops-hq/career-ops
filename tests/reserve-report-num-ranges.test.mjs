// reserve-report-num.mjs: which numbers a reservation gets, and who may release
// them (#1426). The command line's spellings are in reserve-report-num-cli-args.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatReportNumber, releaseReportNumbers, reserveReportNumbers } from '../reserve-report-num.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'reserve-report-num.mjs');
for (const key of Object.keys(process.env)) if (key.startsWith('CAREER_OPS_')) delete process.env[key];

/** A data root holding these report files and, when given, one tracker row. */
function fixture(t, reports = [], row = null) {
  const rootDir = mkdtempSync(join(tmpdir(), 'reserve-ranges-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const options = { rootDir, reportsDir: join(rootDir, 'reports'), trackerPath: join(rootDir, 'applications.md'), batchStateFile: join(rootDir, 'batch-state.tsv') };
  mkdirSync(options.reportsDir);
  for (const file of reports) writeFileSync(join(options.reportsDir, file), '');
  if (row) writeFileSync(options.trackerPath, ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', row, ''].join('\n'));
  return {
    options,
    reserve: async (count) => [...await reserveReportNumbers(count, options)],
    held: () => readdirSync(options.reportsDir).filter((file) => file.endsWith('-RESERVED.md')).sort(),
  };
}

test('a range starts after the highest number in use, four digits included', async (t) => {
  for (const [reports, row, count, expected] of [
    [['007-acme.md'], null, 2, [8, 9]],
    [['999-acme.md', '1001-taken.md'], null, 3, [1002, 1003, 1004]],
    // Someone else's reservation counts, and the free number below it is left alone.
    [['005-acme.md', '007-RESERVED.md'], null, 3, [8, 9, 10]],
    // The tracker counts too, by row number and by linked report, with no report file.
    [[], '| 7 | 2026-01-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [12](../reports/012-acme.md) | |', 1, [13]],
    [[], '| 1000 | 2026-01-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | — | |', 1, [1001]],
  ]) {
    const f = fixture(t, reports, row);
    const before = f.held();
    assert.deepEqual(await f.reserve(count), expected);
    assert.deepEqual(f.held(), [...before, ...expected.map((num) => `${formatReportNumber(num)}-RESERVED.md`)].sort());
  }
});

test('a range past the largest safe number reserves nothing', async (t) => {
  const f = fixture(t, [`${Number.MAX_SAFE_INTEGER - 1}-existing.md`]);
  await assert.rejects(f.reserve(2), RangeError);
  assert.deepEqual(f.held(), []);
});

test('a late release does not take a number that was reserved again', async (t) => {
  const f = fixture(t);
  const first = await reserveReportNumbers(1, f.options);
  await releaseReportNumbers(first, f.options);
  assert.deepEqual(f.held(), []);
  const second = await reserveReportNumbers(1, f.options);
  assert.deepEqual([...second], [...first]);
  await releaseReportNumbers(first, f.options);
  assert.deepEqual(f.held(), ['001-RESERVED.md']);
  await releaseReportNumbers(second, f.options);
  assert.deepEqual(f.held(), []);
});

test('the command prints one number for --count 1, and refuses counts and ranges it cannot serve', (t) => {
  const f = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, CAREER_OPS_ROOT: f.options.rootDir, CAREER_OPS_REPORTS_DIR: f.options.reportsDir, CAREER_OPS_TRACKER: f.options.trackerPath, CAREER_OPS_BATCH_STATE: f.options.batchStateFile },
  });
  assert.equal(run('--count', '1').stdout, '001\n');
  for (const args of [['--count', '0'], ['--count', '999'], ['--release', '009-004'], ['--release', '1-9007199254740992'], ['--release', '1-51']]) {
    const result = run(...args);
    assert.equal(result.status, 1, describeSpawn(result, args.join(' ')));
  }
  assert.deepEqual(f.held(), ['001-RESERVED.md']);
});
