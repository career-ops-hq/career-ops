import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const script = fileURLToPath(new URL('../close-stale.mjs', import.meta.url));
const tracker = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  '| 7 | 2026-10-01 | Acme | Engineer | 4.5/5 | Applied | - | - | |',
  '',
].join('\n');
const applied = date => `7\t${date}\tEvaluated\tApplied\tset-status\tmoved from #9`;
const promotion = '7\t2026-12-20\tEvaluated\tApplied\tdedup-tracker\tfrom #9';

function confirm(lines) {
  const root = mkdtempSync(join(tmpdir(), 'close-stale-dedup-'));
  try {
    const data = join(root, 'data');
    mkdirSync(data);
    const apps = join(data, 'applications.md');
    const log = join(data, 'status-log.tsv');
    const ledger = lines.join('\n') + '\n';
    writeFileSync(apps, tracker);
    writeFileSync(log, ledger);
    const result = spawnSync(process.execPath, [script, '--today', '2026-12-24', '--days', '60', '--confirm'], {
      encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: apps, CAREER_OPS_FOLLOWUPS: '' },
    });
    assert.equal(result.status, 0, describeSpawn(result));
    const report = JSON.parse(result.stdout);
    assert.equal(report.metadata.appliedRows, 1);
    if (report.metadata.closed === 0) {
      assert.equal(readFileSync(apps, 'utf8'), tracker);
      assert.equal(readFileSync(log, 'utf8'), ledger);
    }
    return report;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [name, lines] of [
  ['a 23-day-old application followed by a promotion', [applied('2026-12-01'), promotion]],
  ['an application exactly 60 days old', [applied('2026-10-25'), promotion]],
  ['a corrected application date', [applied('2026-10-02'), '7\t2026-12-01\t-\tApplied\tcorrection\t', promotion]],
  ['the latest application when dates were logged out of order', [applied('2026-12-01'), applied('2026-10-02'), promotion]],
  ['a recent application without a promotion', ['7\t2026-12-01\tEvaluated\tApplied\tset-status\t']],
]) {
  test(`close-stale keeps ${name} unchanged`, () => {
    const { metadata, candidates } = confirm(lines);
    assert.equal(metadata.closed, 0);
    assert.equal(metadata.recent, 1);
    assert.deepEqual(candidates, []);
  });
}

test('a promotion does not restart the clock for a 61-day-old application', () => {
  const { metadata, candidates } = confirm([applied('2026-10-24'), promotion]);
  assert.equal(metadata.closed, 1);
  assert.equal(candidates[0].referenceDate, '2026-10-24');
  assert.equal(candidates[0].ageDays, 61);
});

test('a promotion alone leaves the evaluation date as the fallback', () => {
  const { metadata, candidates } = confirm([promotion]);
  assert.equal(metadata.closed, 1);
  assert.equal(candidates[0].referenceDate, '2026-10-01');
});

test('a retracted application no longer protects the row', () => {
  const { metadata, candidates } = confirm([
    applied('2026-10-24'), applied('2026-12-01'), '7\t2026-12-02\tApplied\t-\tcorrection\t', promotion,
  ]);
  assert.equal(metadata.closed, 1);
  assert.equal(candidates[0].referenceDate, '2026-10-24');
});

test('the promotion still anchors the check for subsequent transitions', () => {
  const lines = [applied('2026-10-24'), '7\t2026-11-01\tApplied\tResponded\tset-status\t', promotion];
  assert.equal(confirm(lines).metadata.closed, 1);
  const { metadata, skipped } = confirm([...lines, '7\t2026-12-21\tApplied\tResponded\tset-status\t']);
  assert.equal(metadata.closed, 0);
  assert.equal(skipped[0].reason, 'status-log');
});
