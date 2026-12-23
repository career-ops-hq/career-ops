// tests/funnel-velocity-empty-benchmarks.test.mjs — `--benchmarks ""` is a
// usage error, as `--benchmarks=` already is.
//
// requireOperand refuses `--benchmarks=` and a swallowed flag, but an empty
// string after the flag (a shell variable that expanded to nothing) read as
// absent, so the funnel was calibrated against the default benchmarks instead
// of the file asked for, at exit 0.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'funnel-velocity-empty-benchmarks-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'funnel-velocity.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('--benchmarks "" exits 1 instead of using the default benchmarks', () => {
  for (const args of [['--benchmarks', ''], ['--benchmarks', '  '], ['--summary', '--benchmarks', ''], ['--benchmarks', '', '--help']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--benchmarks requires a value/);
    assert.equal(r.stdout, '');
  }
});

test('control: a named --benchmarks file is still read', () => {
  const r = run('--benchmarks', join(ROOT, 'templates', 'benchmarks.yml'));
  assert.equal(r.status, 0, describeSpawn(r));
});
