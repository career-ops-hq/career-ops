// rejection-latency.mjs parsed --courtesy-days with Number.parseInt and let the
// remainder go, so `--courtesy-days abc` and `--courtesy-days -5` ran at the
// 30-day default and `--courtesy-days 2.5` became 2 — a threshold the caller
// never set, reported as fact at exit 0. A non-positive-integer value is now
// refused, and an invalid config/profile.yml value is called out on stderr.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = join(import.meta.dirname, '..');
const env0 = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));

function scratch(profileYaml) {
  const root = mkdtempSync(join(tmpdir(), 'rejection-latency-courtesy-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');
  writeFileSync(join(root, 'active-interviews.md'), '');
  if (profileYaml !== undefined) {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'profile.yml'), profileYaml);
  }
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'rejection-latency.mjs'), ...args], {
    encoding: 'utf8', timeout: 30000, env: { ...env0, CAREER_OPS_ROOT: root },
  });
  return { root, run };
}

test('a --courtesy-days that is not a positive integer is refused', () => {
  const { root, run } = scratch();
  try {
    for (const value of ['abc', '2.5', '-5', '0', '10x', '9007199254740993', '9'.repeat(400)]) {
      const r = run('--courtesy-days', value);
      assert.equal(r.status, 2, `--courtesy-days ${value}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /--courtesy-days must be a positive integer/, r.stderr);
      assert.equal(r.stdout, '');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a valid --courtesy-days is honoured', () => {
  const { root, run } = scratch();
  try {
    const r = run('--courtesy-days', '7');
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /"courtesyDays": 7/, r.stdout);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an invalid profile courtesy_days warns and falls back to the default', () => {
  const { root, run } = scratch('candidate: {}\nrejection_latency:\n  courtesy_days: soon\n');
  try {
    const r = run();
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /courtesy_days must be a positive whole number/, r.stderr);
    assert.match(r.stdout, /"courtesyDays": 30/, r.stdout);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an invalid profile courtesy_days warning says the CLI value is used when --courtesy-days overrides it', () => {
  const { root, run } = scratch('candidate: {}\nrejection_latency:\n  courtesy_days: soon\n');
  try {
    const r = run('--courtesy-days', '7');
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /"courtesyDays": 7/, r.stdout);
    assert.match(r.stderr, /courtesy_days must be a positive whole number/, r.stderr);
    assert.match(r.stderr, /--courtesy-days 7 is used/, r.stderr);
    assert.doesNotMatch(r.stderr, /using the default/, r.stderr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
