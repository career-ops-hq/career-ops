// tests/providers/careerplug-fractional-probe.test.mjs — a positive fractional
// caller page bound (ctx.maxPages) is the narrowest walk: one page (the shared
// rule in _page-bound.mjs, #10656), not zero pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/careerplug.mjs';

const HOST = 'acme-example.careerplug.com';
const PAGE = '<!DOCTYPE html><html><body id="cp-html"><a href="/jobs/123"><span class="name">Role One</span></a></body></html>';

test('a fractional ctx.maxPages (0.5) reads one page instead of zero pages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => { calls.push(url); return PAGE; },
  };
  const jobs = await provider.fetch({ name: 'Acme Example', careers_url: `https://${HOST}/jobs` }, ctx);
  assert.deepEqual(calls, [`https://${HOST}/jobs`]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
  assert.equal(jobs[0].url, `https://${HOST}/jobs/123`);
});
