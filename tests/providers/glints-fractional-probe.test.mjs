// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, glints kept the integer guard
// Number.isInteger(probeLimit), so 0.5 fell through to Infinity and the walk
// read every page the entry's max_pages allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import glints from '../../providers/glints.mjs';

test('glints fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const pages = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (_url, opts) => {
      const page = JSON.parse(opts.body).variables.data.page;
      pages.push(page);
      return {
        data: {
          searchJobsV3: {
            jobsInPage: [{ id: `job-${page}`, title: `Role ${page}`, company: { name: 'Acme' }, city: { name: 'Singapore' } }],
            hasMore: true,
          },
        },
      };
    },
  };
  const entry = { name: 'Acme', provider: 'glints', pageSize: 1, max_pages: 5, searchKeywords: 'engineer' };
  const jobs = await glints.fetch(entry, ctx);
  assert.equal(pages.length, 1);
  assert.equal(pages[0], 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 1');
});
