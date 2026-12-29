import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rmSync } from './helpers.mjs';
import { withFailureStreakRunner } from './helpers/batch-failure-streak.mjs';

// An outage, an expired login or a broken install fails every offer in the
// worker CLI, and each failure spends one of that offer's retries. After
// WORKER_FAILURE_STREAK in a row the run stops starting offers and leaves the
// rest pending.
test('three offers in a row failing in the worker CLI stop the run; the rest stay pending', () => withFailureStreakRunner(({ dir, run }) => {
  const outage = run({ offers: 5, acts: Array(5).fill('outage'), args: '--parallel 1' });
  assert.equal(outage.calls, 3, outage.output);
  assert.match(outage.output, /=== Stopped: the claude CLI failed on 3 offers in a row \(last #3,/);
  assert.doesNotMatch(outage.output, /order is approximate/, 'one worker at a time has a known order');
  assert.match(outage.output, /Batch Summary[\s\S]*=== Stopped: the claude CLI failed/, 'the stop is repeated after the summary');
  assert.deepEqual(outage.rows.map(r => [r[0], r[2], r[8]]), [['1', 'failed', '1'], ['2', 'failed', '1'], ['3', 'failed', '1']],
    'offers 4 and 5 were never started');

  // A declined offer is not a worker CLI failure: it ends the run of failures.
  const mixed = run({ offers: 4, acts: ['outage', 'outage', 'decline', 'outage'], args: '--parallel 1' });
  assert.equal(mixed.calls, 4, mixed.output);
  assert.doesNotMatch(mixed.output, /=== Stopped:/);

  // In parallel, the workers already running when the third failure comes in
  // still finish: at most WORKER_FAILURE_STREAK + parallel - 1 offers start.
  const parallel = run({ offers: 6, acts: Array(6).fill('outage'), args: '--parallel 2' });
  assert.match(parallel.output, /=== Stopped: the claude CLI failed on 3 offers in a row .* this order is approximate\./, parallel.output);
  assert.ok(parallel.calls >= 3 && parallel.calls <= 4, `${parallel.calls} workers started`);
  assert.ok(parallel.rows.length <= 4, 'the run stopped starting offers');

  // A worker hands a CLI failure to the scheduler as its exit status, which is
  // not a fatal one: two failures collected after the last launch still merge.
  const drained = run({ offers: 2, acts: ['outage', 'outage'], args: '--parallel 3' });
  assert.equal(drained.calls, 2, drained.output);
  assert.match(drained.output, /=== Merging tracker additions ===[\s\S]*Batch Summary/);
  assert.doesNotMatch(drained.output, /=== Stopped:/);

  // One pass can collect an offer that did not fail along with three failures.
  // It counts first wherever it was launched, so it neither hides the third
  // failure nor changes the count the notice repeats after the summary.
  // kill -0 reports every worker as running until all four have started, then
  // waits for them to finish, so one pass collects them all.
  // An offer that paused in that pass is left out of a plain rerun, so the
  // notice names --resume-paused as well. The pausing worker waits for the
  // pass to start: an earlier pass would see its pause and stop for that.
  for (const [declined, last, act] of [[2, 4, 'decline'], [4, 3, 'decline'], [4, 3, 'pause']]) {
    const samePass = run({ offers: 5, acts: Array(5).fill('outage'), args: '--parallel 4', setup: `
      DECLINED=${declined}
      DECLINED_ACT=${act}
      FOUR_FINISHED=
      rm -f all-started
      kill() {
        local p
        if [[ -z "$FOUR_FINISHED" && "$1" == -0 && " \${pids[*]-} " == *" $2 "* ]]; then
          [[ \${#pids[@]} == 4 && "$2" == "\${pids[0]}" ]] || return 0
          : > all-started
          for p in "\${pids[@]}"; do while builtin kill -0 "$p" 2>/dev/null; do command sleep 0.05; done; done
          FOUR_FINISHED=1
        fi
        builtin kill "$@"
      }` });
    assert.equal(samePass.calls, 4, samePass.output);
    assert.deepEqual(samePass.output.match(/failed on \d+ offers in a row \(last #\d+/g),
      Array(2).fill(`failed on 3 offers in a row (last #${last}`), samePass.output);
    const paused = act === 'pause';
    assert.equal(samePass.rows.find(r => r[0] === String(declined))[2], paused ? 'paused_rate_limit' : 'failed', samePass.output);
    assert.equal(samePass.output.match(/=== Stopped:.*\n=== .*--resume-paused/g)?.length ?? 0, paused ? 2 : 0, samePass.output);
  }

  // That pause left its marker behind. The next run clears it instead of
  // stopping for it.
  assert.ok(existsSync(join(dir, 'batch/batch-runner.paused')));
  const next = run({ offers: 2, acts: ['decline', 'decline'], args: '--parallel 1' });
  assert.equal(next.calls, 2, next.output);
  assert.doesNotMatch(next.output, /Batch paused/);
}));

test('a run that stops early after finishing an offer merges its own row, not what the offer left', () => withFailureStreakRunner(({ dir, run }) => {
  const additions = join(dir, 'batch/tracker-additions');
  // The run finishes offer 1 and stops at the third failure in a row after it,
  // so the result waiting to merge is this run's own.
  const twice = run({ ids: [1, 2, 3, 4, 5], acts: ['finish', 'outage', 'outage', 'outage', 'outage'], args: '--parallel 1' });
  assert.match(twice.output, /=== Stopped:/, twice.output);
  assert.equal(twice.rows.find(r => r[0] === '1')[2], 'completed', twice.output);
  assert.match(twice.output, /^merge sees: 1\.tsv$/m, twice.output);

  // An offer the run never reaches, already failed once with its row waiting,
  // holds the merge. The limit in the notice gets the next run to it.
  rmSync(additions, { recursive: true, force: true });
  mkdirSync(additions, { recursive: true });
  writeFileSync(join(additions, '4.tsv'), 'row\n');
  const spent = run({ ids: [1, 2, 3, 4], acts: ['row', 'outage', 'outage'], args: '--parallel 1 --max-retries 2',
    state: [`4\thttps://example.com/job/4\tfailed\t-\t-\t904\t-\t-\t1`] });
  assert.doesNotMatch(spent.output, /merge sees/, spent.output);
  const limits = [...spent.output.matchAll(/offer #\d+ was cut off or failed.* with --max-retries (\d+) or higher /g)].map(m => m[1]);
  assert.deepEqual(limits, ['2', '2'], spent.output);
  const reached = run({ ids: [1, 2, 3, 4], acts: Array(4).fill('decline'), args: `--parallel 1 --max-retries ${limits[0]}`, state: spent.rows.map(r => r.join('\t')) });
  assert.match(reached.output, /^merge sees: *$/m, reached.output);
  assert.deepEqual(readdirSync(additions), [], reached.output);
}));
