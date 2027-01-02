// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, jobstreet kept the integer guard
// Number.isSafeInteger(ctx.maxPages), so 0.5 was not taken as a probe bound at
// all and the walk read every page the entry budget allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import jobstreet from '../../providers/jobstreet.mjs';

const ENTRY = { name: 'Acme', siteKey: 'ID-Main', appendWorkType: false };

test('jobstreet fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      const page = Number(new URL(url).searchParams.get('page'));
      return {
        data: Array.from({ length: 30 }, (_, i) => ({
          id: String(page * 1000 + i),
          title: `Role ${page}-${i}`,
          advertiser: { description: 'Acme' },
          locations: [{ label: 'Jakarta' }],
        })),
        totalCount: 1000,
      };
    },
  };
  const jobs = await jobstreet.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]).searchParams.get('page'), '1');
  assert.equal(jobs.length, 30);
  assert.equal(jobs[0].title, 'Role 1-0');
});
