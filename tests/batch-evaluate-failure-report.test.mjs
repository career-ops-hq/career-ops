// batch-evaluate-gemini.mjs, failure reporting.
//
// A per-offer failure leaves its pipeline line pending and prints a line to
// stderr, and the run then announced "Batch processing complete!" and exited 0
// whatever happened. A caller that reads the exit status (a cron entry, a
// wrapper, the shell batch runner) was told the batch succeeded when nothing
// was evaluated. The batch is now counted and the status follows it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeTrackerAdditions, processPipelineBatch, summarizeBatch, EXIT_QUOTA } from '../batch-evaluate-gemini.mjs';

test('a rejected offer is recorded instead of vanishing', async () => {
  const indices = [10, 11, 12, 13];
  const seen = [];
  const failures = new Map();
  const results = await processPipelineBatch(indices, 2, async (lineIdx) => {
    seen.push(lineIdx);
    if (lineIdx === 12) throw new Error('model returned no SCORE_SUMMARY');
    return { line: `done ${lineIdx}`, processed: true };
  }, { failures });
  assert.deepEqual(seen.sort((a, b) => a - b), indices);
  assert.deepEqual([...results.keys()].sort((a, b) => a - b), [10, 11, 13]);
  assert.equal(failures.size, 1);
  assert.equal(failures.get(12).message, 'model returned no SCORE_SUMMARY');
});

test('an offer the evaluator declined to process counts as a failure, not a success', async () => {
  const indices = [20, 21];
  const failures = new Map();
  const results = await processPipelineBatch(indices, 1, async (lineIdx) => (
    lineIdx === 21 ? { line: 'pending', processed: false } : { line: 'done', processed: true }
  ), { failures });
  assert.equal(results.get(20).processed, true);
  assert.equal(failures.size, 1);
  assert.match(failures.get(21).message, /did not process/);
});

test('every offer failing is a failed run, not a completed one', () => {
  const failures = new Map([[1, new Error('boom')], [2, new Error('boom')]]);
  const summary = summarizeBatch(new Map(), failures, 2);
  assert.equal(summary.failed, 2);
  assert.equal(summary.exitCode, 1);
  assert.doesNotMatch(summary.line, /complete/i);
  assert.match(summary.line, /0 of 2/);
  assert.match(summary.line, /2 failed/);
});

test('a clean run stays a completed run', () => {
  const results = new Map([[1, { line: 'a', processed: true }], [2, { line: 'b', processed: true }]]);
  const summary = summarizeBatch(results, new Map(), 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.exitCode, 0);
  assert.match(summary.line, /2 of 2/);
  assert.match(summary.line, /complete/i);
});

test('a partial run says how many failed and still exits non-zero', () => {
  const results = new Map([[1, { line: 'a', processed: true }], [2, { line: 'b', processed: true }]]);
  const failures = new Map([[3, new Error('rate limited')]]);
  const summary = summarizeBatch(results, failures, 3);
  assert.equal(summary.failed, 1);
  assert.equal(summary.exitCode, 1);
  assert.match(summary.line, /2 of 3/);
  assert.match(summary.line, /1 failed/);
});

test('the daily quota stopping the run is not a failure', async () => {
  // processPipelineBatch records every unprocessed result in `failures`, so the
  // quota result was counted twice: once as the quota, once as a failure, and
  // the run exited 1 where docs/AUTOMATION.md promises 75.
  const failures = new Map();
  const results = await processPipelineBatch([1, 2, 3, 4, 5], 1, async (lineIdx) => {
    if (lineIdx === 1) return { line: 'done', processed: true };
    if (lineIdx === 2) return { line: 'pending', processed: false, outcome: 'quota-exhausted' };
    return { line: 'pending', processed: false, outcome: 'not-started' };
  }, { failures });
  const summary = summarizeBatch(results, failures, 5);
  assert.equal(summary.failed, 0, 'the quota result is not a failed offer');
  assert.equal(summary.exitCode, EXIT_QUOTA);
  assert.match(summary.line, /1 of 5 pending offers evaluated/);
});

test('an offer left for a re-check is not a failure', async () => {
  const failures = new Map();
  const results = await processPipelineBatch([1, 2], 1, async (lineIdx) => (
    lineIdx === 1
      ? { line: 'done', processed: true }
      : { line: 'pending', processed: false, outcome: 'unconfirmed-dead-posting' }
  ), { failures });
  const summary = summarizeBatch(results, failures, 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.exitCode, 0);
  assert.match(summary.line, /1 of 2 pending offers evaluated/);
});

test('a failure that also has a result still counts once', () => {
  const results = new Map([[1, { line: 'a', processed: false, outcome: 'failed' }]]);
  const failures = new Map([[1, new Error('the evaluator did not process this offer')]]);
  const summary = summarizeBatch(results, failures, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.exitCode, 1);
  assert.match(summary.line, /0 of 2 pending offers evaluated/);
});

test('a tracker merge that throws is reported, not swallowed', () => {
  // The catch around the merge only printed a warning, so a run that never
  // recorded its rows in the tracker still exited 0.
  const said = [];
  const log = { log: (m) => said.push(`out:${m}`), error: (m) => said.push(`err:${m}`) };
  assert.equal(mergeTrackerAdditions(() => { throw new Error('tracker is locked'); }, log), false);
  assert.deepEqual(said, ['err:⚠️ Failed to merge tracker: tracker is locked']);
});

test('a tracker merge that works returns true and prints its output', () => {
  const said = [];
  const log = { log: (m) => said.push(`out:${m}`), error: (m) => said.push(`err:${m}`) };
  assert.equal(mergeTrackerAdditions(() => 'merged 2 rows\n', log), true);
  assert.deepEqual(said, ['out:merged 2 rows']);
});
