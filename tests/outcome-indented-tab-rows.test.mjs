// tests/outcome-indented-tab-rows.test.mjs: outcome.mjs selects indented and
// tab-separated tracker rows, as set-status.mjs does.
//
// outcome.mjs hands the status write to set-status.mjs, which reads rows that
// are indented or tab-separated inside the outer pipes. outcome.mjs parsed the
// tracker without those options, so `node outcome.mjs 2 rejected` stopped at
// "No tracker row with #2" for such a row, and a company selector failed the
// same way: the outcome could not be recorded at all. merge-tracker and
// verify-pipeline had the same gap (#9271).
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name}: ${e.message}`); } };

const PLAIN_ROW = '| 1 | 2026-02-01 | Acme | Backend Engineer | 4.2/5 | Applied | ❌ |  | plain row |';
const INDENTED_ROW = '  | 2 | 2026-02-02 | Globex | Data Engineer | 3.8/5 | Applied | ❌ |  | indented row |';
const TAB_ROW = '|3\t2026-02-03\tInitech\tPlatform Engineer\t3.5/5\tApplied\t❌\t\ttab row|';
const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  PLAIN_ROW,
  INDENTED_ROW,
  TAB_ROW,
  '',
].join('\n');

/** Record a real (not dry-run) outcome on a fresh copy of TRACKER. */
function outcome(...args) {
  const root = mkdtempSync(join(tmpdir(), 'outcome-row-layout-test-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, TRACKER);
    const r = spawnSync(process.execPath, [join(ROOT, 'outcome.mjs'), ...args, '--json'], {
      cwd: root,
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker, CAREER_OPS_DATA_DIR: '' },
    });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* asserted by the caller */ }
    return {
      r,
      json,
      lines: readFileSync(tracker, 'utf-8').split('\n'),
      journal: json?.outcomeDir && existsSync(join(json.outcomeDir, 'outcome.md')),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Assert the outcome landed on `row` alone, keeping its layout. */
function assertRecorded(result, row, expectedDir) {
  assert.strictEqual(result.r.status, 0, describeSpawn(result.r));
  assert.match(result.json?.outcomeDir ?? '', expectedDir, JSON.stringify(result.json));
  assert.ok(result.journal, 'no outcome journal was written');
  const expected = row.replace(/Applied(?=\s*[|\t])/, 'Rejected');
  const updated = result.lines.filter(line => line.startsWith(expected.split('Rejected')[0]));
  assert.strictEqual(updated.length, 1, `row not found in:\n${result.lines.join('\n')}`);
  assert.ok(updated[0].includes('Rejected'), `status not set: ${updated[0]}`);
  const others = [PLAIN_ROW, INDENTED_ROW, TAB_ROW].filter(other => other !== row);
  for (const other of others) assert.ok(result.lines.includes(other), `unrelated row changed: ${other}`);
}

console.log('\noutcome.mjs: indented and tab-separated tracker rows');

ok('an indented row is selected by number and its status set', () => {
  assertRecorded(outcome('2', 'rejected'), INDENTED_ROW, /2_globex_data-engineer$/);
});

ok('an indented row is selected by company', () => {
  assertRecorded(outcome('Globex', 'rejected'), INDENTED_ROW, /2_globex_data-engineer$/);
});

ok('a tab-separated row is selected by number and its status set', () => {
  assertRecorded(outcome('3', 'rejected'), TAB_ROW, /3_initech_platform-engineer$/);
});

ok('a tab-separated row is selected by company', () => {
  assertRecorded(outcome('Initech', 'rejected'), TAB_ROW, /3_initech_platform-engineer$/);
});

ok('a plain pipe row still records its outcome', () => {
  assertRecorded(outcome('1', 'rejected'), PLAIN_ROW, /1_acme_backend-engineer$/);
});
