// tests/discover-ats-security-guards.test.mjs — offline security regression
// tests for discover-ats.mjs: strict --help ordering, missing/equals-form flag
// operand rejection, and symlink/directory/oversized --in & portals.yml guards.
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
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'discover-ats.mjs');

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

test('discover-ats rejects --help with bad flags, boolean =values, and missing/empty operands', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'da-cli-guards-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const okHelp = spawnSync(process.execPath, [CLI, '--help'], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(okHelp.status, 0, okHelp.stderr);
  assert.match(okHelp.stdout, /Usage:/);

  for (const args of [
    ['--help', '--bogus'],
    ['-h', '--write=true'],
    ['--help=1'],
    ['--in'],
    ['--in='],
    ['--in', ''],
    ['--in', '', '--help'],
    ['--in', '-h'],
    ['--vendors', ''],
    ['--vendors='],
    ['--vendors', '--help'],
  ]) {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)} must exit 1: ${r.stdout}${r.stderr}`);
  }
});

test('discover-ats follows symlinked --in and portals.yml, and refuses a directory or oversized target', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'da-sec-guards-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'da-sec-out-')));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const outsideFile = join(outside, 'secret.yml');
  writeFileSync(outsideFile, 'companies:\n  - name: Acme\n');

  // Directory as --in
  const dirIn = join(dir, 'in-dir');
  mkdirSync(dirIn);
  const rInDir = spawnSync(process.execPath, [CLI, '--in', dirIn], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(rInDir.status, 1, rInDir.stdout + rInDir.stderr);
  assert.match(rInDir.stderr, /Refusing non-regular/);

  // Oversized (> 16 MiB) --in
  const hugeIn = join(dir, 'huge.yml');
  writeFileSync(hugeIn, Buffer.alloc(16 * 1024 * 1024 + 1, 0x20));
  const rHuge = spawnSync(process.execPath, [CLI, '--in', hugeIn], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });
  assert.equal(rHuge.status, 1, rHuge.stdout + rHuge.stderr);
  assert.match(rHuge.stderr, /exceeds maximum size/);

  // Directory as CAREER_OPS_PORTALS
  const dirPortals = join(dir, 'portals-dir');
  mkdirSync(dirPortals);
  const rPortDir = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir, { CAREER_OPS_PORTALS: dirPortals }),
  });
  assert.equal(rPortDir.status, 1, rPortDir.stdout + rPortDir.stderr);
  assert.match(rPortDir.stderr, /refusing unsafe portals\.yml/i);

  // A symlinked --in is read, and a symlinked portals.yml is read (and written
  // through, below) instead of refused.
  const symIn = join(dir, 'sym-in.yml');
  // Offline: the resolver would otherwise query every board it finds in the
  // linked file, and this test is about the link, not about the network
  // (santifer on #8673).
  const offline = join(dir, 'offline.mjs');
  writeFileSync(offline, "globalThis.fetch = async () => { throw new Error('offline test: no network'); };\n");
  if (canSymlink(outsideFile, symIn)) {
    const rSymIn = spawnSync(process.execPath, ['--import', pathToFileURL(offline).href, CLI, '--in', symIn], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: cleanEnv(dir),
    });
    assert.doesNotMatch(rSymIn.stderr, /Refusing symlink/);
    assert.match(rSymIn.stdout + rSymIn.stderr, /Acme/);

    const portalsTarget = join(outside, 'real-portals.yml');
    writeFileSync(portalsTarget, 'tracked_companies:\n  - name: Existing Co\n');
    const symPortals = join(dir, 'sym-portals.yml');
    if (canSymlink(portalsTarget, symPortals)) {
      const rSymPort = spawnSync(process.execPath, [CLI], {
        cwd: dir,
        encoding: 'utf-8',
        timeout: 60_000,
        env: cleanEnv(dir, { CAREER_OPS_PORTALS: symPortals }),
      });
      assert.doesNotMatch(rSymPort.stderr, /refusing unsafe portals\.yml/i);
      assert.doesNotMatch(rSymPort.stderr, /Refusing symlink/);
    }
  }
});
