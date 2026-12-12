import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isoMinusDays, MAX_DAYS } from '../close-stale.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'close-stale.mjs');

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-06-01 | Old Co | Engineer | 4.0/5 | Applied | ✅ | [1](reports/001-x.md) | |',
  '',
].join('\n');

test('isoMinusDays rejects invalid dates, negative/non-integer offsets, and out-of-range ISO years', () => {
  assert.equal(isoMinusDays('2026-03-09', 0), '2026-03-09');
  assert.equal(isoMinusDays('2026-10-24', MAX_DAYS), '1926-11-18');
  assert.throws(() => isoMinusDays('2026-10-24', 999_999_999), RangeError);
  assert.throws(() => isoMinusDays('2026-10-24', 1_000_000), RangeError);
  assert.throws(() => isoMinusDays('0001-01-01', 500), RangeError);
  assert.throws(() => isoMinusDays('2026-10-24', -1), RangeError);
  assert.throws(() => isoMinusDays('2026-10-24', 1.5), RangeError);
  assert.throws(() => isoMinusDays('not-a-date', 10), RangeError);
});

test('CLI fails cleanly without touching tracker when --days exceeds MAX_DAYS or underflows year 0000', () => {
  const root = mkdtempSync(join(tmpdir(), 'close-stale-bounds-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, TRACKER);
    const cleanEnv = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_FOLLOWUPS: '' };

    for (const args of [
      ['--today', '2026-10-24', '--days', '999999999'],
      ['--today', '2026-10-24', '--days', String(MAX_DAYS + 1)],
      ['--today', '0001-01-01', '--days', '500'],
    ]) {
      const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf-8', env: cleanEnv, timeout: 30_000 });
      assert.ok(exitedNonZero(r), describeSpawn(r, `${args.join(' ')} should fail`));
      assert.match(r.stderr, /--days expects|outside ISO YYYY-MM-DD bounds/);
      assert.doesNotMatch(r.stderr, /Invalid time value/);
      assert.equal(readFileSync(tracker, 'utf-8'), TRACKER);
    }

    const ok = spawnSync(process.execPath, [SCRIPT, '--today', '2026-10-24', '--days', String(MAX_DAYS)], {
      encoding: 'utf-8',
      env: cleanEnv,
      timeout: 30_000,
    });
    assert.equal(ok.status, 0, describeSpawn(ok));
    assert.equal(JSON.parse(ok.stdout).metadata.cutoff, '1926-11-18');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
