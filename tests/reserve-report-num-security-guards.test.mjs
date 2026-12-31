// tests/reserve-report-num-security-guards.test.mjs — regression tests for
// reserve-report-num.mjs symlinked sentinel refusal (--gc and --release) and
// --help + extra/unknown argument rejection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gcStaleReportReservations, releaseReportNumbers } from '../reserve-report-num.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'reserve-report-num.mjs');

function cleanEnv(dir) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')),
  );
  return {
    ...base,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_REPORTS_DIR: join(dir, 'reports'),
    CAREER_OPS_TRACKER: join(dir, 'applications.md'),
    CAREER_OPS_BATCH_STATE: join(dir, 'batch-state.tsv'),
  };
}

function trySymlink(target, linkPath) {
  try {
    symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

test('reserve-report-num --help rejects extra or unknown trailing flags while plain --help succeeds', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rrn-help-guards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = cleanEnv(dir);

  const okHelp = spawnSync(process.execPath, [CLI, '--help'], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(okHelp.status, 0, okHelp.stderr);
  assert.match(okHelp.stdout, /Usage: node reserve-report-num\.mjs/);

  for (const args of [['--help', '--bogus'], ['-h', 'extra']]) {
    const res = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /unrecognized argument/);
    assert.equal(existsSync(join(dir, 'reports')), false);
  }
});

test('gcStaleReportReservations and releaseReportNumbers do not follow or delete symlinked sentinels', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rrn-symlink-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reportsDir = join(dir, 'reports');
  mkdirSync(reportsDir, { recursive: true });

  const outside = join(dir, 'outside-secret.json');
  writeFileSync(outside, JSON.stringify({ pid: 999999, token: 'owned-token' }));
  const oldTime = new Date(Date.now() - 24 * 60 * 60 * 1000);
  utimesSync(outside, oldTime, oldTime);

  const linkSentinel = join(reportsDir, '007-RESERVED.md');
  if (!trySymlink(outside, linkSentinel)) {
    t.skip('symlink creation requires elevated privilege on Windows');
    return;
  }

  const staleRegular = join(reportsDir, '008-RESERVED.md');
  writeFileSync(staleRegular, JSON.stringify({ pid: 999999, token: 'dead-owner' }));
  utimesSync(staleRegular, oldTime, oldTime);

  const gcCount = await gcStaleReportReservations({
    rootDir: dir,
    reportsDir,
    trackerPath: join(dir, 'applications.md'),
    maxAgeMs: 1000,
  });
  assert.equal(gcCount, 1);
  assert.equal(existsSync(staleRegular), false);
  assert.equal(existsSync(linkSentinel), true);
  assert.equal(existsSync(outside), true);

  const relCount = await releaseReportNumbers([7], {
    rootDir: dir,
    reportsDir,
    trackerPath: join(dir, 'applications.md'),
    reservationToken: 'owned-token',
    force: true,
  });
  assert.equal(relCount, 0);
  assert.equal(readFileSync(outside, 'utf8'), JSON.stringify({ pid: 999999, token: 'owned-token' }));
});
