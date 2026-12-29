// tests/sponsor-check-empty-company.test.mjs — `--company ""` is a usage
// error, as `--company=` already is.
//
// requireOperand refuses `--company=` and a swallowed flag, but an empty
// string after the flag (a shell variable that expanded to nothing) read as a
// query for no company: the register was loaded and the run answered
// "not-found" at exit 0, a verdict about a company nobody named. A company of
// only spaces did the same, since the lookup trims it to nothing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTER_FIXTURE } from '../sponsor-check.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'sponsor-check-empty-company-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'), { recursive: true });
// A local register, so nothing is downloaded.
const register = join(root, 'register.csv');
writeFileSync(register, `${REGISTER_FIXTURE}\n`);

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'sponsor-check.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('--company "" exits 1 instead of answering not-found for no company', () => {
  for (const args of [['--company', ''], ['--company='], ['--company', '', '--help'], ['--company', '   ']]) {
    const r = run('--register', register, ...args);
    assert.equal(r.status, 1, `${args.join(' ')}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--company requires a value/);
    assert.doesNotMatch(r.stdout, /"verdict"/);
  }
});

test('control: a named company is still checked, padded or not', () => {
  for (const company of ['Wayve Technologies', '  Wayve Technologies  ']) {
    const r = run('--register', register, '--company', company);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /"verdict"/);
  }
});
