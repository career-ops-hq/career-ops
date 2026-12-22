// tests/upskill-min-reports.test.mjs — `upskill.mjs --min-reports` takes a
// positive integer.
//
// parseInt read `--min-reports abc`, `0`, `-1` and `""` as the default of 5,
// and `2x` as 2, so a mistyped threshold gave a gap map for a threshold nobody
// asked for, at exit 0. A missing operand (`--min-reports --summary`) was
// already refused.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'upskill-min-reports-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
// An empty tracker lands on "not enough data", which echoes the threshold.
writeFileSync(join(root, 'data', 'applications.md'),
  '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'upskill.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('a --min-reports that is not a positive integer exits 1 instead of using 5', () => {
  for (const value of ['abc', '0', '-1', '2x', '1.5']) {
    const r = run('--min-reports', value);
    assert.equal(r.status, 1, `--min-reports ${JSON.stringify(value)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--min-reports must be a positive integer/);
    assert.equal(r.stdout, '');
  }
});

test('an empty --min-reports is refused like --min-reports=, before --help exits 0', () => {
  for (const args of [['--min-reports', ''], ['--min-reports', '  '], ['--min-reports='], ['--min-reports', '', '--help'], ['-h', '--min-reports', 'abc']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--min-reports (requires a value|must be a positive integer)/);
  }
});

test('control: --min-reports N still sets the threshold, in both spellings', () => {
  for (const args of [['--min-reports', '3'], ['--min-reports=3']]) {
    const r = run(...args);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).threshold, 3);
  }
});
