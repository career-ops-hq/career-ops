// The empty-queue path prints the batch summary and then decides the run's exit
// status, exactly like the path that processed offers. It used to print the
// summary and exit 0 unconditionally, so a run whose summary said "Hard
// failures: 1 — this run failed" still reported success to anything gating on
// the exit status.
//
// The second half is which rows the summary counts: a row keeps its status and
// error after the run that wrote them, so only this run's outcomes may count. A
// recovery record leaves completed_at empty, and for those the started_at cell
// answers the same question; an old row with an empty completed_at used to be
// counted as this run's, and failed a later clean run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

// `rows` are the state-file rows as [status, started_at, completed_at, error].
// The input file is empty, so every case here takes the empty-queue path.
function run(rows, args = []) {
  const root = mkdtempSync(join(tmpdir(), 'batch-empty-verdict-'));
  try {
    const batch = join(root, 'batch');
    const bin = join(root, 'bin');
    mkdirSync(join(batch, 'tracker-additions'), { recursive: true });
    mkdirSync(bin);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    const url = (id) => `http://localhost/jobs/${id}`;
    // Offer 1 is in the input and already completed; the failure rows are in
    // the state file but no longer in the input. Nothing is pending, so the run
    // takes the empty-queue path and still has to decide its exit status from
    // what the summary reports.
    writeFileSync(join(batch, 'batch-input.tsv'),
      `id\turl\tsource\tnotes\n1\t${url(1)}\ttest\t-\n`);
    writeFileSync(join(batch, 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + rows.map(([status, started, completed, error], i) => `${i + 1}\t${url(i + 1)}\t${status}\t${started}\t${completed}\t00${i + 1}\t4.2\t${error}\t1\n`).join(''));
    for (const name of ['reconcile-pipeline.mjs', 'verify-pipeline.mjs']) writeFileSync(join(root, name), '\n');
    writeFileSync(join(root, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('009');\n");
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const result = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    });
    assert.ifError(result.error);
    assert.match(result.stdout, /No offers to process\./, describeSpawn(result, '\n'));
    assert.match(result.stdout, /=== Batch Summary ===/);
    return result;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const OLD = '2020-01-01T00:00:00Z';
const LATER = '2099-01-01T00:00:00Z';

test('an empty queue whose summary reports a hard failure exits non-zero', () => {
  const result = run([['completed', OLD, OLD, ''], ['failed', OLD, LATER, 'worker exited 1']]);
  assert.match(result.stdout, /Hard failures: 1/, describeSpawn(result, '\n'));
  assert.ok(exitedNonZero(result), describeSpawn(result, '\n'));
});

test('a hard failure from an earlier run does not fail an empty run', () => {
  const result = run([['completed', OLD, OLD, ''], ['failed', OLD, OLD, 'worker exited 1']]);
  assert.doesNotMatch(result.stdout, /Hard failures: 1/, describeSpawn(result, '\n'));
  assert.equal(result.status, 0, describeSpawn(result, '\n'));
});

test('a row with no completed_at is attributed by its started_at, not to the current run', () => {
  // The shape a recovery record leaves: started long ago, completed empty.
  const result = run([['completed', OLD, OLD, ''], ['failed', OLD, '', 'worker exited 1']]);
  assert.doesNotMatch(result.stdout, /Hard failures: 1/, describeSpawn(result, '\n'));
  assert.equal(result.status, 0, describeSpawn(result, '\n'));
});

test('a row with no completed_at that this run started still counts', () => {
  const result = run([['completed', OLD, OLD, ''], ['failed', LATER, '', 'worker exited 1']]);
  assert.match(result.stdout, /Hard failures: 1/, describeSpawn(result, '\n'));
  assert.ok(exitedNonZero(result), describeSpawn(result, '\n'));
});
