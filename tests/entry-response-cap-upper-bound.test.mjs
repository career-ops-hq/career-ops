// tests/entry-response-cap-upper-bound.test.mjs — applyEntryResponseCap()
// accepted any finite max_response_mb >= 1, so a portals.yml entry could set
// max_response_mb: 100000 and turn the 10 MB body cap into ~100 GB (memory
// exhaustion from a hostile board). Give the setting a sane ceiling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEntryResponseCap } from '../lib/entry-response-cap.mjs';

test('a huge max_response_mb is clamped to a sane ceiling', async () => {
  const ctx = { fetchJson: async (url, opts) => opts };
  applyEntryResponseCap(ctx, { name: 'HugeCo', max_response_mb: 100000 });
  const opts = await ctx.fetchJson('https://x', {});
  assert.ok(opts.maxBytes <= 1024 * 1024 * 1024, `maxBytes ${opts.maxBytes} exceeds the ceiling`);
  assert.ok(opts.maxBytes >= 10 * 1024 * 1024, 'a legitimate large cap is still allowed');
});

test('a sane max_response_mb is still applied exactly', async () => {
  const ctx = { fetchJson: async (url, opts) => opts };
  applyEntryResponseCap(ctx, { name: 'BigCo', max_response_mb: 20 });
  const opts = await ctx.fetchJson('https://x', {});
  assert.equal(opts.maxBytes, 20 * 1024 * 1024);
});
