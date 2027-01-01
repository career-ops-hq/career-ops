import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEntryTimeout } from '../lib/entry-timeout.mjs';

function recordingCtx() {
  const calls = [];
  const record = (method) => async (url, opts = {}) => { calls.push({ method, url, opts }); return method; };
  return { calls, ctx: { fetchJson: record('fetchJson'), fetchText: record('fetchText'), fetchResponse: record('fetchResponse') } };
}

test('a later entry without timeout_ms does not inherit the previous entry timeout', async () => {
  const { ctx, calls } = recordingCtx();
  const original = ctx.fetchJson;

  applyEntryTimeout(ctx, { name: 'SlowCo', timeout_ms: 60_000 });
  applyEntryTimeout(ctx, { name: 'DefaultCo' });
  await ctx.fetchJson('https://example.com/jobs', { redirect: 'error' });

  assert.equal(ctx.fetchJson, original);
  assert.equal(calls[0].opts.timeoutMs, undefined);
  assert.equal(calls[0].opts.redirect, 'error');
});

test('a reused ctx takes the newest entry timeout rather than stacking wrappers', async () => {
  const { ctx, calls } = recordingCtx();

  applyEntryTimeout(ctx, { name: 'SlowCo', timeout_ms: 60_000 });
  applyEntryTimeout(ctx, { name: 'OtherCo', timeout_ms: 15_000 });
  await ctx.fetchText('https://example.com/jobs');

  assert.equal(calls[0].opts.timeoutMs, 15_000);
});

test('an unusable timeout_ms on a reused ctx restores the original fetcher', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { ctx, calls } = recordingCtx();
  const original = ctx.fetchText;

  applyEntryTimeout(ctx, { name: 'SlowCo', timeout_ms: 60_000 });
  applyEntryTimeout(ctx, { name: 'BadCo', timeout_ms: 'big' });
  await ctx.fetchText('https://example.com/jobs');

  assert.equal(ctx.fetchText, original);
  assert.equal(calls[0].opts.timeoutMs, undefined);
});
