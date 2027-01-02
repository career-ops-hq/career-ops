// tests/dedup-tracker-security-guards.test.mjs — offline security regression
// tests for dedup-tracker.mjs: unexpected positional rejection, symlinked tracker/bak
// /pending-moves refusal, and non-object pending moves JSON resilience.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEDUP = join(ROOT, 'dedup-tracker.mjs');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const DUP_TRACKER = [
  '# Applications Tracker',
  '',
  HEADER,
  SEP,
  '| 1 | 2026-10-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ | [1](reports/001-acme.md) |  |',
  '| 2 | 2026-10-02 | Acme | Backend Engineer | 4.0/5 | Evaluated | ❌ | [1](reports/001-acme.md) |  |',
  '',
].join('\n');

function cleanEnv(trackerPath, extra = {}) {
  return {
    ...process.env,
    CAREER_OPS_TRACKER: trackerPath,
    CAREER_OPS_ROOT: dirname(trackerPath),
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_FOLLOWUPS: '',
    ...extra,
  };
}

function canSymlink(target, linkPath, type = 'file') {
  try {
    symlinkSync(target, linkPath, type);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return false;
    throw err;
  }
}

test('dedup-tracker rejects unexpected positional args (including --help extra) without mutating tracker', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, DUP_TRACKER);

  for (const args of [['dry-run'], ['extra'], ['--help', 'extra'], ['--dryrun'], ['--help', '--dryrun'], ['--dry-run=1']]) {
    const r = spawnSync(process.execPath, [DEDUP, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(tracker),
    });
    assert.equal(r.status, 1, `args ${args.join(' ')} must exit 1: ${r.stdout}${r.stderr}`);
    assert.equal(readFileSync(tracker, 'utf-8'), DUP_TRACKER, `args ${args.join(' ')} must not mutate tracker`);
  }
});

test('dedup-tracker --help prints usage and leaves the tracker alone', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-help-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, DUP_TRACKER);

  for (const flag of ['--help', '-h']) {
    const r = spawnSync(process.execPath, [DEDUP, flag], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(tracker),
    });
    assert.equal(r.status, 0, `${flag} must exit 0: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /Usage:.*dedup-tracker\.mjs/);
    assert.equal(readFileSync(tracker, 'utf-8'), DUP_TRACKER, `${flag} must not mutate tracker`);
  }
});

test('dedup-tracker follows a symlinked tracker, refuses a directory tracker, and refuses a symlinked .bak target', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-sym-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-out-')));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const outsideFile = join(outside, 'secret.md');
  writeFileSync(outsideFile, 'UNCHANGED');

  // Directory as CAREER_OPS_TRACKER
  const dirTracker = join(dir, 'dir-tracker');
  mkdirSync(dirTracker);
  const rDir = spawnSync(process.execPath, [DEDUP, '--dry-run'], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 60_000,
    env: cleanEnv(dirTracker),
  });
  assert.equal(rDir.status, 1, rDir.stdout + rDir.stderr);
  assert.match(rDir.stderr, /Refusing unsafe tracker target/);

  // Symlink as CAREER_OPS_TRACKER is followed, like a linked data/applications.md
  const linkedTracker = join(outside, 'linked-applications.md');
  writeFileSync(linkedTracker, DUP_TRACKER);
  const symTracker = join(dir, 'sym-applications.md');
  if (canSymlink(linkedTracker, symTracker, 'file')) {
    const rSym = spawnSync(process.execPath, [DEDUP, '--dry-run'], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(symTracker),
    });
    assert.equal(rSym.status, 0, rSym.stdout + rSym.stderr);
    assert.match(rSym.stdout, /duplicates removed/);
    assert.equal(readFileSync(linkedTracker, 'utf-8'), DUP_TRACKER, 'dry-run must not mutate the linked tracker');
  }

  // A linked data/applications.md under the data root is followed the same way.
  const linkedRoot = join(dir, 'data-root');
  mkdirSync(join(linkedRoot, 'data'), { recursive: true });
  const rootTarget = join(outside, 'root-linked-applications.md');
  writeFileSync(rootTarget, DUP_TRACKER);
  if (canSymlink(rootTarget, join(linkedRoot, 'data', 'applications.md'), 'file')) {
    const env = { ...cleanEnv(join(linkedRoot, 'data', 'applications.md')) };
    delete env.CAREER_OPS_TRACKER;
    const rRoot = spawnSync(process.execPath, [DEDUP, '--dry-run'], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...env, CAREER_OPS_TRACKER: '' },
    });
    assert.equal(rRoot.status, 0, rRoot.stdout + rRoot.stderr);
    assert.match(rRoot.stdout, /duplicates removed/);
  }

  // Symlink as .bak destination must be refused before mutating tracker or target
  const liveTracker = join(dir, 'applications.md');
  writeFileSync(liveTracker, DUP_TRACKER);
  const symBak = `${liveTracker}.pre-dedup.bak`;
  if (canSymlink(outsideFile, symBak, 'file')) {
    const rBak = spawnSync(process.execPath, [DEDUP], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(liveTracker),
    });
    assert.equal(rBak.status, 1, rBak.stdout + rBak.stderr);
    assert.equal(readFileSync(outsideFile, 'utf-8'), 'UNCHANGED');
    assert.equal(readFileSync(liveTracker, 'utf-8'), DUP_TRACKER);
  }
});

test('dedup-tracker aborts before mutation on non-object, oversized, or symlinked .dedup-pending-moves.json', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-pend-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-pout-')));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, DUP_TRACKER);

  // Array JSON in .dedup-pending-moves.json stops before mutating tracker and leaves file intact
  const pending = join(dir, '.dedup-pending-moves.json');
  writeFileSync(pending, '[]');
  const rArr = spawnSync(process.execPath, [DEDUP], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 60_000,
    env: cleanEnv(tracker),
  });
  assert.equal(rArr.status, 1, rArr.stdout + rArr.stderr);
  assert.match(rArr.stderr, /pending moves JSON must be an object/);
  assert.equal(readFileSync(tracker, 'utf-8'), DUP_TRACKER);
  assert.equal(readFileSync(pending, 'utf-8'), '[]');

  // Oversized (> 16 MiB) pending file also stops before mutating tracker and is not deleted
  writeFileSync(pending, Buffer.alloc(16 * 1024 * 1024 + 1, 0x20));
  const rHuge = spawnSync(process.execPath, [DEDUP], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 60_000,
    env: cleanEnv(tracker),
  });
  assert.equal(rHuge.status, 1, rHuge.stdout + rHuge.stderr);
  assert.match(rHuge.stderr, /exceeds maximum size/);
  assert.equal(readFileSync(tracker, 'utf-8'), DUP_TRACKER);

  // Symlinked .dedup-pending-moves.json is refused with status 1 without touching tracker or target
  rmSync(pending, { force: true });
  const outsideJson = join(outside, 'pending-target.json');
  writeFileSync(outsideJson, JSON.stringify({ contacts: [{ from: 99, to: 1 }], followups: [] }));
  if (canSymlink(outsideJson, pending, 'file')) {
    const rPendSym = spawnSync(process.execPath, [DEDUP], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(tracker),
    });
    assert.equal(rPendSym.status, 1, rPendSym.stdout + rPendSym.stderr);
    assert.match(rPendSym.stderr, /Refusing symlink/);
    assert.equal(readFileSync(tracker, 'utf-8'), DUP_TRACKER);
  }
});

test('dedup-tracker enforces 32 MiB size limit in both live and dry-run modes', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-dedup-huge-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const hugeTracker = join(dir, 'applications.md');
  writeFileSync(hugeTracker, Buffer.alloc(32 * 1024 * 1024 + 1, 0x20));

  for (const args of [['--dry-run'], []]) {
    const r = spawnSync(process.execPath, [DEDUP, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(hugeTracker),
    });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /exceeds maximum size/);
  }
});
