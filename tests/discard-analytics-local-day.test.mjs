// discard-analytics.mjs reads --since as a day where the user is (it refuses a
// value after localToday()), but the log writers stamp UTC instants
// (batch-runner.sh `date -u`, reconcile-pipeline toISOString). Comparing the
// two as text put the day boundary at UTC midnight: in Tokyo, `--since` today
// found nothing all morning, and in Los Angeles it took in the previous
// evening's discards. The per-day buckets and the Period line used the UTC day
// as well. Each run pins TZ so the result does not depend on the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = fileURLToPath(new URL('../discard-analytics.mjs', import.meta.url));

function run(tz, lines, since) {
  const dir = mkdtempSync(join(tmpdir(), 'discard-analytics-local-day-'));
  try {
    const log = join(dir, 'discard.log');
    writeFileSync(log, lines.join('\n') + '\n');
    return spawnSync(process.execPath, [SCRIPT, '--log', log, '--since', since],
      { cwd: dir, encoding: 'utf8', timeout: 20000, env: { ...process.env, TZ: tz } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('east of UTC, a morning discard counts on the local day', () => {
  const result = run('Asia/Tokyo', [
    '2026-11-30T14:00:00Z\thttps://example.com/jobs/1\twrong domain', // Nov 30, 23:00 JST
    '2026-11-30T23:30:00Z\thttps://example.com/jobs/2\tbelow-min-score', // Dec 1, 08:30 JST
  ], '2026-12-01');
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /^Total discards: 1$/m, describeSpawn(result));
  assert.match(result.stdout, /^Period: 2026-12-01 to 2026-12-01$/m);
});

test('west of UTC, an evening discard stays on the local day', () => {
  const result = run('America/Los_Angeles', [
    '2026-12-01T04:00:00Z\thttps://example.com/jobs/1\twrong domain', // Nov 30, 20:00 PST
    '2026-12-01T18:00:00Z\thttps://example.com/jobs/2\tbelow-min-score', // Dec 1, 10:00 PST
  ], '2026-12-01');
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /^Total discards: 1$/m, describeSpawn(result));
  assert.match(result.stdout, /^Period: 2026-12-01 to 2026-12-01$/m);
});

test('a log line without a time keeps its date as written', () => {
  const result = run('America/Los_Angeles', [
    '2026-12-01\thttps://example.com/jobs/1\twrong domain',
  ], '2026-12-01');
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /^Total discards: 1$/m, describeSpawn(result));
  assert.match(result.stdout, /^Period: 2026-12-01 to 2026-12-01$/m);
});

test('a space or lowercase t between date and time is read as the same instant', () => {
  const result = run('Asia/Tokyo', [
    '2026-11-30 23:30:00Z\thttps://example.com/jobs/1\twrong domain', // Dec 1, 08:30 JST
    '2026-11-30t23:30:00z\thttps://example.com/jobs/2\tbelow-min-score', // Dec 1, 08:30 JST
  ], '2026-12-01');
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /^Total discards: 2$/m, describeSpawn(result));
  assert.match(result.stdout, /^Period: 2026-12-01 to 2026-12-01$/m);
});
