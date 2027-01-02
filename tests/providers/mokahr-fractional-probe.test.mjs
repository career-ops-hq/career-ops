// tests/providers/mokahr-fractional-probe.test.mjs — a positive fractional
// caller page bound (ctx.maxPages) is the narrowest walk: one page (the shared
// rule in _page-bound.mjs, #10656), not zero pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/mokahr.mjs';

const URL = 'https://app.mokahr.com/social-recruitment/example-labs/123456';

test('a fractional ctx.maxPages (0.5) reads one page instead of zero pages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return { code: 0, success: true, data: { jobs: [{ id: 'p1', title: 'Role One', locations: [{ cityName: '北京' }] }] } };
    },
  };
  const jobs = await provider.fetch({ name: 'Example Labs', careers_url: URL, keywords: ['AI'] }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
