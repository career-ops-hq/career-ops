// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, apple set maxPages = Math.min(entry max, 0.5)
// while still treating the call as a probe, and its page-1 loop ran zero times:
// no request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import apple from '../../providers/apple.mjs';

test('apple fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const search = {
    loaderData: {
      search: {
        searchResults: [
          { id: '2001', postingTitle: 'Role One', transformedPostingTitle: 'role-one', postDateInGMT: '2026-12-01T00:00:00Z' },
        ],
        totalRecords: 1,
      },
    },
  };
  const html = `window.__staticRouterHydrationData = JSON.parse("${JSON.stringify(JSON.stringify(search)).slice(1, -1)}")`;
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
  };
  const jobs = await apple.fetch({ name: 'Apple', apple: { queries: ['engineer'] } }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get('page'), '1');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
