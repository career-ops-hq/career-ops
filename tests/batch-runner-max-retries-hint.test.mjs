import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// An offer that has used its tries was skipped with "use --retry-failed to
// force", but --retry-failed applies the same limit. Only a higher
// --max-retries starts it again, so that is what the message has to name.
function fixture(root) {
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // The prefetch makes no request: its address check, lib/egress-pin.mjs, is not
  // in this root, and the runner skips the prefetch when that check fails.
  writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
  writeFileSync(join(batch, 'batch-state.tsv'),
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
    + '1\thttp://localhost/jobs/1\tfailed\t-\t-\t-\t-\tLogin expired · Run /login to sign in again\t2\n');
  writeFileSync(join(root, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('001');\n");
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  const calls = join(root, 'calls.log');
  // A failure the runner neither retries nor pauses on (an overloaded API would be).
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho call >> "$CALLS"\necho "Login expired · Run /login to sign in again"\nexit 1\n', { mode: 0o755 });
  return {
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0),
    run: (...args) => {
      const result = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
        encoding: 'utf8', timeout: 120000,
        env: { ...process.env, CALLS: calls, PATH: bin + delimiter + process.env.PATH },
      });
      assert.ifError(result.error);
      return result;
    },
  };
}

test('an offer out of tries is skipped with advice that works', () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-max-retries-'));
  try {
    const f = fixture(root);
    for (const args of [[], ['--retry-failed']]) {
      const result = f.run(...args);
      assert.equal(result.status, 0, describeSpawn(result, '\n'));
      const skip = result.stdout.split('\n').find((line) => line.startsWith('SKIP #1'));
      assert.match(skip ?? '', /2 used, limit 2; raise --max-retries/, `args: ${args.join(' ') || '(none)'}`);
      assert.doesNotMatch(skip, /use --retry-failed/);
      assert.equal(f.calls(), 0, 'no worker starts while the offer is out of tries');
    }
    // The advice starts a worker, and this stub worker fails: the run reports
    // that in its status now, where it used to exit 0 with the failure only in
    // the summary.
    const retried = f.run('--max-retries', '3');
    assert.equal(f.calls(), 1, 'the advice starts a worker');
    assert.equal(retried.status, 1, describeSpawn(retried, '\n'));
    assert.match(retried.stdout, /Hard failures: 1 — this run failed/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
