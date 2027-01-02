// Non-numeric rate_limit_retry values must warn and keep the default, not be
// coerced by Number() into 0 rounds, 0 s or 1 board at a time.
//
// Run:  node --test tests/deferred-board-retry-validation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRateLimitRetry, RATE_LIMIT_RETRY_DEFAULTS } from '../lib/deferred-board-retry.mjs';

test('non-numeric rate_limit_retry values warn and keep the defaults', () => {
  const warnings = [];
  const policy = resolveRateLimitRetry({ rounds: [], base_delay_s: '', concurrency: true }, (m) => warnings.push(m));
  assert.deepEqual(policy, { ...RATE_LIMIT_RETRY_DEFAULTS });
  assert.equal(warnings.length, 3);
});

test('numeric strings are still read as numbers', () => {
  const policy = resolveRateLimitRetry({ rounds: '2', base_delay_s: '30' });
  assert.equal(policy.rounds, 2);
  assert.equal(policy.base_delay_s, 30);
});
