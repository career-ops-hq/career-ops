import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/join.mjs';

test('join: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async () => {
      calls.push(1);
      const page = calls.length;
      return {
        data: {
          publicJobs: {
            items: [{ id: page, title: `Role ${page}`, createdAt: '2026-12-01T00:00:00Z', descriptionHtml: '<p>x</p>' }],
            pageInfo: { pageCount: 5 },
          },
        },
      };
    },
  };
  const entry = { name: 'Acme', careers_url: 'https://join.com/companies/acme', company_id: 7 };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
