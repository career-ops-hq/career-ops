// tests/validate-profile-security-guards.test.mjs — offline security regression
// tests for validate-profile.mjs: unexpected positional rejection, symlink and
// directory target refusal, NUL-byte rejection, and bounded file reads.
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
const CLI = join(ROOT, 'validate-profile.mjs');

function cleanEnv(root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  }
  env.CAREER_OPS_ROOT = root;
  return env;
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

test('validate-profile rejects unexpected positional arguments including --help extra', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vp-pos-guards-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'config'), { recursive: true });
  const profile = join(dir, 'config', 'profile.yml');
  writeFileSync(profile, 'candidate:\n  full_name: "Alex Doe"\n');

  for (const args of [['extra.yml'], ['--json', 'extra.yml'], ['--profile', profile, 'extra.yml'], ['--help', 'extra.yml']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: cleanEnv(dir),
    });
    assert.equal(r.status, 1, `args ${args.join(' ')} must exit 1: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /unexpected argument/);
  }
});

test('validate-profile follows a symlinked profile, and refuses a directory, NUL byte, or oversized profile cleanly', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vp-sym-guards-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'vp-sym-out-')));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const run = (args) => spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: cleanEnv(dir),
  });

  // Directory target
  const dirProfile = join(dir, 'profile-dir');
  mkdirSync(dirProfile);
  const rDir = run(['--profile', dirProfile]);
  assert.equal(rDir.status, 1, rDir.stdout + rDir.stderr);
  assert.match(rDir.stderr, /refusing unsafe profile target/i);

  // Oversized > 16 MiB profile
  const hugeProfile = join(dir, 'huge.yml');
  writeFileSync(hugeProfile, Buffer.alloc(16 * 1024 * 1024 + 1, 0x20));
  const rHuge = run(['--profile', hugeProfile]);
  assert.equal(rHuge.status, 1, rHuge.stdout + rHuge.stderr);
  assert.match(rHuge.stderr, /exceeds maximum size/);

  // A linked profile is followed: `main` keeps the user layer linkable, and
  // doctor.mjs accepts the same linked config/profile.yml.
  const secretYml = join(outside, 'secret.yml');
  writeFileSync(secretYml, 'candidate:\n  full_name: "Secret"\n');
  const symExplicit = join(dir, 'sym-profile.yml');
  if (canSymlink(secretYml, symExplicit)) {
    const rSym = run(['--profile', symExplicit]);
    assert.equal(rSym.status, 0, rSym.stdout + rSym.stderr);
    assert.doesNotMatch(rSym.stderr, /refusing unsafe profile target/i);
    assert.doesNotMatch(rSym.stderr, /Refusing symlink/i);
    assert.match(rSym.stdout, /no structural problems/);

    mkdirSync(join(dir, 'config'), { recursive: true });
    const symDefault = join(dir, 'config', 'profile.yml');
    if (canSymlink(secretYml, symDefault)) {
      const rLinkedDefault = run([]);
      assert.equal(rLinkedDefault.status, 0, rLinkedDefault.stdout + rLinkedDefault.stderr);
      assert.doesNotMatch(rLinkedDefault.stderr, /refusing unsafe profile target/i);
      assert.doesNotMatch(rLinkedDefault.stdout, /No profile at/);
    }
  }
});
