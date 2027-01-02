// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, yourator took Math.min(entry max, 0.5) as its
// page cap and its page-1 loop ran zero times: no request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import yourator from '../../providers/yourator.mjs';

test('yourator fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    transport: 'http',
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return {
        payload: {
          hasMore: false,
          jobs: [{ name: 'Role One', path: '/companies/co/jobs/1', location: '臺北市', company: { brand: 'Co' } }],
        },
      };
    },
  };
  const jobs = await yourator.fetch({ name: 'Yourator' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], 'https://www.yourator.co/api/v4/jobs?page=1');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
