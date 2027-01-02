// A positive fractional ctx.maxPages (a health-probe bound such as 0.5)
// must read one page. Before the fix, solidjobs only recognised integer
// bounds, so 0.5 was not taken as a probe bound at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import solidjobs from '../../providers/solidjobs.mjs';

const ENTRY = { name: 'SolidJobs IT', careers_url: 'https://solid.jobs/public-api/offers/it' };

test('solidjobs fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return {
        jobs: [{ title: 'Role 1', url: 'https://solid.jobs/o/1/career-ops', company: 'Acme', locations: ['Prague'] }],
        pageSize: 1,
        totalCount: 100,
      };
    },
  };
  const jobs = await solidjobs.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 1');
});
