import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEntryResponseCap } from '../lib/entry-response-cap.mjs';

const MB = 1024 * 1024;

function recordingCtx() {
  const calls = [];
  const record = (method) => async (url, opts = {}) => {
    calls.push({ method, url, opts });
  };
  return {
    calls,
    ctx: {
      fetchJson: record('fetchJson'),
      fetchText: record('fetchText'),
      fetchResponse: record('fetchResponse'),
    },
  };
}

test('a later entry without max_response_mb does not inherit the previous entry cap', async () => {
  const { ctx, calls } = recordingCtx();
  const original = ctx.fetchJson;

  applyEntryResponseCap(ctx, { name: 'SmallCo', max_response_mb: 1 });
  applyEntryResponseCap(ctx, { name: 'BigCo' });
  await ctx.fetchJson('https://example.com/jobs', { redirect: 'follow' });

  assert.equal(ctx.fetchJson, original);
  assert.equal(calls[0].opts.maxBytes, undefined);
  assert.equal(calls[0].opts.redirect, 'follow');
});

test('a reused ctx takes the newest entry cap rather than stacking wrappers', async () => {
  const { ctx, calls } = recordingCtx();

  applyEntryResponseCap(ctx, { name: 'SmallCo', max_response_mb: 1 });
  applyEntryResponseCap(ctx, { name: 'BigCo', max_response_mb: 20 });
  await ctx.fetchText('https://example.com/jobs');

  assert.equal(calls[0].opts.maxBytes, 20 * MB);
});
