import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rmSync } from './helpers.mjs';
import { withFailureStreakRunner } from './helpers/batch-failure-streak.mjs';

test('a run that stops before an offer whose last attempt left a row merges nothing', () => withFailureStreakRunner(({ dir, run }) => {
  // The merge takes every waiting row it does not refuse. What a cut-off attempt
  // left was set aside when the run started, but its worker may have outlived
  // the earlier run; what a failed attempt left stays until its offer starts
  // again. So a run that stops before an offer that was cut off, or that failed
  // with a row waiting, merges nothing. Offer 6 finished: its row waits as well.
  const additions = join(dir, 'batch/tracker-additions');
  const quarantine = join(dir, 'batch/logs/quarantine');
  const report = join(dir, 'reports/905-role.md');
  mkdirSync(join(dir, 'reports'), { recursive: true });
  const finished = '6\thttps://example.com/job/6\tcompleted\t-\t-\t906\t4.2\t-\t0';
  const skipped = '8\thttps://example.com/job/8\tskipped\t-\t-\t908\t-\tdealbreaker: "rule"\t0';
  const earlier = (status, files) => {
    for (const d of [additions, quarantine]) rmSync(d, { recursive: true, force: true });
    mkdirSync(additions, { recursive: true });
    for (const f of ['6.tsv', ...files]) writeFileSync(join(additions, f), 'row\n');
    writeFileSync(report, 'report\n');
    return [`5\thttps://example.com/job/5\t${status}\t-\t-\t905\t-\t-\t1`, finished, skipped];
  };
  for (const [status, files, parallel] of [
    ['processing', ['5.tsv'], 1],
    // No row yet, but its worker may have outlived the earlier run.
    ['processing', [], 2],
    ['rate_limited', [], 1],
    ['failed', ['5.tsv'], 1],
    ['failed', ['905-role.tsv'], 1],
  ]) {
    const label = `${status} with ${files.join() || 'no row'} at --parallel ${parallel}`;
    const held = run({ ids: parallel > 1 ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 5, 6], acts: Array(4).fill('outage'), args: `--parallel ${parallel}`, state: earlier(status, files) });
    assert.doesNotMatch(held.output, /merge sees/, `${label}\n${held.output}`);
    assert.equal(held.output.match(/=== Results not merged yet: .* offer #5 was cut off or failed.* with --max-retries 2 or higher and without --limit, .*--retry-failed or --resume-paused, .* keep .*batch-state\.tsv /g)?.length, 2, `${label}\n${held.output}`);
    if (status === 'failed') {
      assert.deepEqual(readdirSync(additions).sort(), [...files, '6.tsv'].sort(), label);
      assert.ok(existsSync(report) && !existsSync(quarantine), `${label}: nothing is moved`);
    } else {
      assert.deepEqual(readdirSync(additions), ['6.tsv'], label);
      assert.deepEqual(readdirSync(quarantine).sort(), [...files.map(f => `5-cut-off-905-${f}`), '5-cut-off-905-905-role.md'].sort(), label);
    }
    assert.equal(held.rows.find(r => r[0] === '5')[2], status, label);
    assert.match(held.output, /^Dealbreaker skips: 1 \(SKIP rows not merged yet;/m, label);

    // The next run gets to offer 5, with its leftovers set aside, and merges.
    if (!files.includes('5.tsv')) continue;
    const next = run({ ids: [5, 6], acts: ['decline'], args: '--parallel 1', state: held.rows.map(r => r.join('\t')) });
    assert.match(next.output, /^merge sees: 6\.tsv$/m, `${label}\n${next.output}`);
    assert.doesNotMatch(next.output, /not merged yet/, label);
  }

  // Only --resume-paused gets to a paused offer.
  const paused = run({ ids: [1, 2, 3, 5], acts: Array(3).fill('outage'), args: '--parallel 1 --resume-paused',
    state: [1, 2, 3].map(id => `${id}\thttps://example.com/job/${id}\tpaused_rate_limit\t-\t-\t-\t-\t-\t0`).concat(earlier('paused_rate_limit', ['5.tsv'])) });
  assert.match(paused.output, /offer #5 was cut off or failed.* with --resume-paused and without --limit, --company or --start-from, /, paused.output);

  // A failed offer with no row waiting has nothing the merge could take.
  const rowless = run({ ids: [1, 2, 3, 5, 6], acts: Array(3).fill('outage'), args: '--parallel 1', state: earlier('failed', []) });
  assert.match(rowless.output, /=== Stopped:[\s\S]*^merge sees: 6\.tsv$/m, rowless.output);
  assert.doesNotMatch(rowless.output, /Results not merged yet/);

  // The worker of a killed run can still write the row of its offer while this
  // run is going: here it does so during the first call.
  const outlived = (row) => `
    eval "stub_$(declare -f claude)"
    claude() {
      [[ -s calls.log ]] || { echo row > batch/tracker-additions/5.tsv; sed $'s|^5\\t.*|${row.replaceAll('\t', '\\t')}|' batch/batch-state.tsv > state.tmp && mv state.tmp batch/batch-state.tsv; }
      stub_claude "$@"
    }`;
  const spent = run({ ids: [1, 2, 3, 5, 6], acts: Array(3).fill('outage'), args: '--parallel 1', state: earlier('processing', ['5.tsv']),
    setup: outlived('5\thttps://example.com/job/5\tfailed\t-\t-\t905\t-\t-\t2') });
  assert.match(spent.output, /offer #5 was cut off or failed.* with --max-retries 3 or higher /, spent.output);

  const done = run({ ids: [1, 2, 3, 5, 6], acts: Array(3).fill('outage'), args: '--parallel 1', state: earlier('processing', ['5.tsv']),
    setup: outlived('5\thttps://example.com/job/5\tcompleted\t-\t-\t905\t4.2\t-\t1') });
  assert.match(done.output, /^merge sees: 5\.tsv 6\.tsv$/m, done.output);
  assert.doesNotMatch(done.output, /Results not merged yet/);
}));
