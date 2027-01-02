// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) is a
// one-page probe. Before the fix, tes checked Number.isInteger(ctx?.maxPages),
// so 0.5 was not taken as a probe and the walk read up to max_pages (default
// 150) pages of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import tes from '../../providers/tes.mjs';

const rows = Array.from({ length: 50 }, (_, i) => ({
  id: 1000 + i,
  title: `Role ${i}`,
  canonicalUrl: `/jobs/vacancy/role-${1000 + i}`,
}));

test('tes fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return [{ result: { data: { json: { jobs: rows, totalPages: 10 } } } }];
    },
  };
  const jobs = await tes.fetch({ name: 'Tes', provider: 'tes' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 50);
  assert.equal(jobs[0].title, 'Role 0');
});
