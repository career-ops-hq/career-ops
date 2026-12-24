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

test('stats rejects positional arguments and unknown flags while plain --help exits 0', (t) => {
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

  for (const args of [['extra'], ['--summary', 'extra'], ['--help', 'extra']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(r.status, 1, `args ${args.join(' ')} must exit 1: ${r.stdout}${r.stderr}`);
    // validateFlags owns the positional check now (`rejectPositionals`), so a
    // stray word gets the shared wording, and it still runs before --help.
    assert.match(r.stderr, /unexpected argument\(s\): /);
  }
  // An unknown flag is validateFlags' error, the same wording every other
  // script prints, and it still wins over --help.
  for (const args of [['--summry'], ['--help', '--bogus']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(r.status, 1, `args ${args.join(' ')} must exit 1: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /unrecognized flag/);
  }
});

test('stats follows symlinked sources and refuses a directory or oversized source cleanly', (t) => {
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

  // A scan history past 32 MiB is aggregated line by line, not refused: a
  // lifetime history grows to hundreds of megabytes, and rejecting it left the
  // user with no stats at all (CodeRabbit on #8671).
  const scanHist = join(dir, 'data', 'scan-history.tsv');
  // One valid row before the 32 MiB boundary and one after it: the whole file
  // is streamed, so both have to reach the totals (CodeRabbit on #8671).
  writeFileSync(scanHist, Buffer.concat([
    Buffer.from('https://example.com/job/1\t2026-10-01\texample\tBackend Engineer\tAcme\tscanned\n'),
    Buffer.alloc(32 * 1024 * 1024 + 1, 0x20),
    Buffer.from('\nhttps://example.com/job/2\t2026-10-02\texample\tPlatform Engineer\tGlobex\tscanned\n'),
  ]));
  const rHuge = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(rHuge.status, 0, rHuge.stdout + rHuge.stderr);
  assert.match(rHuge.stdout, /"scan":/);
  const hugeStats = JSON.parse(rHuge.stdout);
  assert.equal(hugeStats.scan.totalRecorded, 2, 'rows on both sides of the 32 MiB boundary reach the totals');
  assert.equal(hugeStats.scan.distinctCompanies, 2, 'both companies are counted');
  rmSync(scanHist, { force: true });

  // The cap still holds for the sources that are read whole: an oversized
  // portals.yml is refused rather than parsed.
  const portalsBig = join(dir, 'portals.yml');
  writeFileSync(portalsBig, Buffer.alloc(32 * 1024 * 1024 + 1, 0x20));
  const rBigPortals = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(rBigPortals.status, 1, rBigPortals.stdout + rBigPortals.stderr);
  assert.match(rBigPortals.stderr, /exceeds maximum size/);
  rmSync(portalsBig, { force: true });

  // A symlinked CAREER_OPS_TRACKER is followed, like the linked tracker the
  // other scripts read.
  const outsideTracker = join(outside, 'secret-tracker.md');
  writeFileSync(
    outsideTracker,
    '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n'
      + '| 1 | 2026-10-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ |  |  |\n',
  );
  const symTracker = join(dir, 'sym-applications.md');
  if (canSymlink(outsideTracker, symTracker)) {
    const rSymTracker = spawnSync(process.execPath, [CLI], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir, { CAREER_OPS_TRACKER: symTracker }),
    });
    assert.equal(rSymTracker.status, 0, rSymTracker.stdout + rSymTracker.stderr);
    assert.match(rSymTracker.stdout, /"tracker": true/);
    assert.doesNotMatch(rSymTracker.stderr, /Refusing/);
  }

  // A symlinked scan-history.tsv is followed too.
  const outsideHistory = join(outside, 'history.tsv');
  // The positional schema, not the old date-first shape: a row stats cannot
  // read would make the assertion below pass on a silently skipped link.
  writeFileSync(outsideHistory, 'https://example.com/job/9\t2026-10-01\tlinkedin\tBackend Engineer\tAcme\tscanned\n');
  if (canSymlink(outsideHistory, scanHist)) {
    const rSymHist = spawnSync(process.execPath, [CLI], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(rSymHist.status, 0, rSymHist.stdout + rSymHist.stderr);
    assert.doesNotMatch(rSymHist.stderr, /Refusing symlink/);
    const linkedStats = JSON.parse(rSymHist.stdout);
    assert.equal(linkedStats.scan.totalRecorded, 1, 'the linked history is parsed, not silently skipped');
  }
});

test('stats does not hang on a FIFO swapped in for a source', (t) => {
  if (process.platform === 'win32') {
    t.skip('mkfifo is POSIX-only');
    return;
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'stats-fifo-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  const fifo = join(dir, 'data', 'scan-history.tsv');
  const made = spawnSync('mkfifo', [fifo], { encoding: 'utf-8' });
  if (made.status !== 0) {
    t.skip(`mkfifo unavailable: ${made.stderr}`);
    return;
  }
  // Without O_NONBLOCK the open waits for a writer that never comes, so this
  // call would time out instead of returning the refusal.
  const r = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 10_000,
    env: cleanEnv(dir),
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /Refusing non-regular/);
});
