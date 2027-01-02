// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one catalogue part. Before the fix, level only recognised integer
// bounds, so 0.5 fell through to a full 16-part scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import level, { LEVEL_CATALOGUE_URLS } from '../../providers/level.mjs';

test('level fetch reads one catalogue part for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    fetchStream: async (url, opts, onText) => {
      calls.push({ url, opts });
      onText('<jobs></jobs>');
    },
  };
  const jobs = await level.fetch({ name: 'Level', provider: 'level' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, LEVEL_CATALOGUE_URLS[0]);
  assert.deepEqual(jobs, []);
});
