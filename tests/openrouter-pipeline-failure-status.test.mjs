// openrouter-runner.mjs `pipeline`, failure reporting.
//
// The batch loop printed "✅ Pipeline processing finished." and exited 0
// whether every listing had been evaluated or every one had failed, and the
// quota-exhaustion `break` left the same success line behind. A wrapper or a
// scheduler reading the exit status was told the run succeeded when nothing
// had been evaluated.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmdPipeline } from '../openrouter-runner.mjs';

const item = (n) => ({ company: `Co${n}`, role: `Role${n}`, url: `https://example.com/${n}` });

test('a run where every listing fails is not a finished run', async () => {
  const out = await cmdPipeline({}, {}, {
    readPending: () => [item(1), item(2)],
    evaluate: async () => ({ success: false }),
  });
  assert.equal(out.processed, 0);
  assert.equal(out.failed, 2);
  assert.equal(out.exitCode, 1);
  assert.doesNotMatch(out.line, /✅/);
});

test('a run with one failure among successes still reports the failure and exits non-zero', async () => {
  const out = await cmdPipeline({}, {}, {
    readPending: () => [item(1), item(2), item(3)],
    evaluate: async (url) => ({ success: !url.endsWith('/2') }),
    markDone: async () => true,
  });
  assert.equal(out.processed, 2);
  assert.equal(out.failed, 1);
  assert.equal(out.exitCode, 1);
  assert.match(out.line, /2 of 3/);
});

test('a clean run stays a finished run', async () => {
  const out = await cmdPipeline({}, {}, {
    readPending: () => [item(1), item(2)],
    evaluate: async () => ({ success: true }),
    markDone: async () => true,
  });
  assert.equal(out.processed, 2);
  assert.equal(out.failed, 0);
  assert.equal(out.exitCode, 0);
  assert.match(out.line, /✅/);
});

test('quota exhaustion stops the run and is not reported as success', async () => {
  const quota = new Error('daily quota exhausted');
  quota.name = 'QuotaExhaustedError';
  const out = await cmdPipeline({}, {}, {
    readPending: () => [item(1), item(2), item(3)],
    evaluate: async () => { throw quota; },
    markDone: async () => true,
  });
  assert.equal(out.stopped, true);
  assert.equal(out.exitCode, 1);
  assert.doesNotMatch(out.line, /✅/);
});

test('no pending listings is not a failure', async () => {
  const out = await cmdPipeline({}, {}, { readPending: () => [], evaluate: async () => ({ success: true }) });
  assert.equal(out.failed, 0);
  assert.equal(out.exitCode, 0);
});
