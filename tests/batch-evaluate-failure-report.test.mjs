// batch-evaluate-gemini.mjs, failure reporting.
//
// A per-offer failure leaves its pipeline line pending and prints a line to
// stderr, and the run then announced "Batch processing complete!" and exited 0
// whatever happened. A caller that reads the exit status (a cron entry, a
// wrapper, the shell batch runner) was told the batch succeeded when nothing
// was evaluated. The batch is now counted and the status follows it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processPipelineBatch, summarizeBatch } from '../batch-evaluate-gemini.mjs';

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
