// tests/batch-runner-numeric-flags.test.mjs — a numeric flag that is not a
// number must be refused at the CLI, not trusted by arithmetic.
//
// `--limit` and `--worker-timeout` are checked at parse time (digits only,
// leading zeroes stripped, bounded so Bash arithmetic cannot wrap), and
// `--rate-limit-sleep` / `--min-score` are checked right after parsing.
// `--parallel` and `--max-retries` were not: both were assigned straight from
// "$2" and then used in `(( ... ))`. With `--parallel 8x` the pool's
// `while :; do ... if (( running < PARALLEL ))` never breaks — Bash reports
// "8x: value too great for base" on every pass and the run spins until it is
// killed, having processed nothing. `--parallel abc` is quieter and worse to
// read: the arithmetic reads `abc` as an unset variable (0), so the run
// silently falls back to one worker.
//
// The CLI contract here matches the flags next to them: a bad value is named
// and refused, before any worker starts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'batch-numeric-flags-'));
  const batch = join(root, 'batch');
  mkdirSync(batch);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/1\ttest\tfirst\n');
  const run = (args) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
    encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PATH: SYSTEM_PATH },
  });
  return { root, run };
}

test('--parallel refuses a value that is not a positive integer', () => {
  const f = fixture();
  try {
    for (const bad of ['8x', 'abc', '0', '-2', '1.5']) {
      const result = f.run(['--dry-run', '--model', 'm', '--parallel', bad]);
      assert.equal(result.status, 1, `--parallel ${bad}: ${describeSpawn(result)}`);
      assert.match(result.stdout + result.stderr, /ERROR: --parallel must be a positive integer/, `--parallel ${bad}`);
    }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('--max-retries refuses a value that is not a non-negative integer', () => {
  const f = fixture();
  try {
    for (const bad of ['2x', 'abc', '-1', '1.5']) {
      const result = f.run(['--dry-run', '--model', 'm', '--max-retries', bad]);
      assert.equal(result.status, 1, `--max-retries ${bad}: ${describeSpawn(result)}`);
      assert.match(result.stdout + result.stderr, /ERROR: --max-retries must be a non-negative integer/, `--max-retries ${bad}`);
    }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a valid --parallel and --max-retries still reach the run', () => {
  const f = fixture();
  try {
    const result = f.run(['--dry-run', '--model', 'm', '--parallel', '3', '--max-retries', '0']);
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.match(result.stdout, /Parallel: 3 \| Max retries: 0/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
