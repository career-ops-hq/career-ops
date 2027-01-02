import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/taleo.mjs';

test('taleo: a fractional ctx.maxPages reads one page', async () => {
  const searchCalls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => '<input name="portal" value="12345">',
    fetchJson: async (url) => {
      searchCalls.push(url);
      const page = searchCalls.length;
      const requisitionList = Array.from({ length: 20 }, (_, i) => ({
        contestNo: `${page}-${i}`,
        column: [{ value: `Role ${page}-${i}` }, { value: 'Toronto' }],
      }));
      return { requisitionList, pagingData: { totalCount: 100 } };
    },
  };
  const entry = { name: 'Taleo', careers_url: 'https://acme.taleo.net/careersection/external/jobsearch.ftl' };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(searchCalls.length, 1);
  assert.equal(jobs.length, 20);
});
