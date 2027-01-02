// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, google set maxPages = Math.min(entry max, 0.5)
// while still treating the call as a probe, and its page loop ran zero times:
// no request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import google from '../../providers/google.mjs';

test('google fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const html = '<!doctype html><a href="/about/careers/applications/jobs/results/123456789-role-one">x</a>';
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    transport: 'http',
    sleep: async () => {},
    fetchText: async (url, opts) => { calls.push({ url, opts }); return html; },
    fetchJson: async () => { throw new Error('google must not call fetchJson'); },
  };
  const jobs = await google.fetch({ name: 'Google', google: { queries: ['business strategy'] } }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get('q'), 'business strategy');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
  assert.equal(jobs[0].externalId, '123456789');
});
