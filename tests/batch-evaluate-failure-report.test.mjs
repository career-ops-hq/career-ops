// batch-evaluate-gemini.mjs, failure reporting.
//
// A per-offer failure leaves its pipeline line pending, and the run used to
// count it as an offer that never started: the summary said nothing failed and
// the status said the batch was fine. A caller that reads the exit status (a
// cron entry, a wrapper, the shell batch runner) was told the batch succeeded
// when every call had thrown. A rejected offer is recorded now, and the count
// and the status follow it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXIT_QUOTA, processPipelineBatch, summarizeRun } from '../batch-evaluate-gemini.mjs';

test('a rejected offer is recorded instead of vanishing', async () => {
  const indices = [10, 11, 12, 13];
  const seen = [];
  const failures = new Map();
  const results = await processPipelineBatch(indices, 2, async (lineIdx) => {
    seen.push(lineIdx);
    if (lineIdx === 12) throw new Error('model returned no SCORE_SUMMARY');
    return { line: `done ${lineIdx}`, processed: true };
  }, failures);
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
  ), failures);
  assert.equal(results.get(20).processed, true);
  assert.equal(failures.size, 1);
  assert.match(failures.get(21).message, /did not process/);
});

test('a rejected offer is a failed run, not an offer that never started', () => {
  const failures = new Map([[1, new Error('boom')], [2, new Error('boom')]]);
  const summary = summarizeRun(new Map(), failures, 2);
  assert.equal(summary.failed, 2);
  assert.equal(summary.evaluated, 0);
  assert.equal(summary.notStarted, 0);
  assert.equal(summary.exitCode, 1);
});

test('a clean run stays a completed run', () => {
  const results = new Map([
    [1, { line: 'a', processed: true }],
    [2, { line: 'b', processed: true }],
  ]);
  const summary = summarizeRun(results, new Map(), 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.evaluated, 2);
  assert.equal(summary.exitCode, 0);
});

test('a partial run counts both kinds of failure and still exits non-zero', () => {
  const results = new Map([
    [1, { line: 'a', processed: true }],
    [2, { line: 'b', processed: true }],
    [3, { line: 'c', processed: false }],
  ]);
  const failures = new Map([[4, new Error('rate limited')]]);
  const summary = summarizeRun(results, failures, 4);
  assert.equal(summary.evaluated, 2);
  assert.equal(summary.failed, 2);
  assert.equal(summary.notStarted, 0);
  assert.equal(summary.exitCode, 1);
});

test('the quota status survives when no offer failed', () => {
  const results = new Map([
    [1, { line: 'a', processed: true }],
    [2, { line: 'b', processed: false, outcome: 'quota-exhausted' }],
  ]);
  const summary = summarizeRun(results, new Map(), 5);
  assert.equal(summary.quotaHit, true);
  assert.equal(summary.exitCode, EXIT_QUOTA);
});
