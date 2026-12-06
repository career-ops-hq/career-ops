// tests/stats-security-guards.test.mjs — offline security regression tests for
// stats.mjs: unexpected positional / unknown flag + USAGE rejection, symlink and
// directory source target refusal, and 32 MiB bounded regular-file reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'stats.mjs');

function cleanEnv(root, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  }
  env.CAREER_OPS_ROOT = root;
  return { ...env, ...extra };
}

function canSymlink(target, linkPath) {
  try {
    symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return false;
    throw err;
  }
}

test('stats rejects positional arguments and unknown flags with USAGE while plain --help exits 0', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'stats-cli-guards-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const okHelp = spawnSync(process.execPath, [CLI, '--help'], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(okHelp.status, 0, okHelp.stderr);
  assert.match(okHelp.stdout, /Usage:/);

  for (const args of [['extra'], ['--summary', 'extra'], ['--help', 'extra'], ['--summry'], ['--help', '--bogus']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(r.status, 1, `args ${args.join(' ')} must exit 1: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /Usage:/);
  }
});

test('stats refuses symlinked, directory, and oversized data sources cleanly', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'stats-sec-guards-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'stats-sec-out-')));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  mkdirSync(join(dir, 'data'), { recursive: true });

  // Directory where portals.yml should be a regular file
  mkdirSync(join(dir, 'portals.yml'));
  const rDir = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(rDir.status, 1, rDir.stdout + rDir.stderr);
  assert.match(rDir.stderr, /Refusing non-regular/);

  rmSync(join(dir, 'portals.yml'), { recursive: true, force: true });

  // Oversized (> 32 MiB) scan-history.tsv
  const scanHist = join(dir, 'data', 'scan-history.tsv');
  writeFileSync(scanHist, Buffer.alloc(32 * 1024 * 1024 + 1, 0x20));
  const rHuge = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(rHuge.status, 1, rHuge.stdout + rHuge.stderr);
  assert.match(rHuge.stderr, /exceeds maximum size/);
  rmSync(scanHist, { force: true });

  // Symlinked CAREER_OPS_TRACKER
  const outsideTracker = join(outside, 'secret-tracker.md');
  writeFileSync(outsideTracker, '| # | Company | Role | Score | Status |\n');
  const symTracker = join(dir, 'sym-applications.md');
  if (canSymlink(outsideTracker, symTracker)) {
    const rSymTracker = spawnSync(process.execPath, [CLI], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir, { CAREER_OPS_TRACKER: symTracker }),
    });
    assert.equal(rSymTracker.status, 1, rSymTracker.stdout + rSymTracker.stderr);
    assert.match(rSymTracker.stderr, /Refusing unsafe tracker target/);
  }

  // Symlinked scan-history.tsv
  if (canSymlink(outsideTracker, scanHist)) {
    const rSymHist = spawnSync(process.execPath, [CLI], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(rSymHist.status, 1, rSymHist.stdout + rSymHist.stderr);
    assert.match(rSymHist.stderr, /Refusing symlink/);
  }
});
