// tests/validate-profile-empty-profile.test.mjs — `--profile ""` is a usage
// error, as `--profile=` already is.
//
// requireOperand refuses `--profile=` and a swallowed flag, but an empty
// string after the flag (a shell variable that expanded to nothing) read as
// absent, so the default profile was validated instead of the one asked for
// and its result was reported as the answer, at exit 0.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'validate-profile-empty-profile-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'config'));
// A clean default profile, so a `--profile ""` read as absent passes on it.
writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Alex Doe"\n');

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'validate-profile.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('--profile "" exits 1 instead of validating the default profile', () => {
  for (const args of [['--profile', ''], ['--profile', '  '], ['--profile', '', '--help'], ['--json', '--profile', '']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--profile requires a value/);
  }
});

test('control: without --profile the default profile is still validated', () => {
  const r = run('--json');
  assert.equal(r.status, 0, describeSpawn(r));
});
