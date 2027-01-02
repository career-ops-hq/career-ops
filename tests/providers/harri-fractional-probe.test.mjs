// A positive fractional ctx.maxPages (a health-probe bound such as 0.5)
// must read one search page. Before the fix, harri only recognised
// integer bounds, so 0.5 walked every page of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import harri from '../../providers/harri.mjs';

const ENTRY = { name: 'ExampleCo', careers_url: 'https://harri.com/AcmeKitchen' };
const PROFILE = { data: { id: 123, type: 'brand', is_archived: false } };
const row = (id) => ({
  id,
  aliasPosition: `Cook ${id}`,
  position: { name: 'Cook' },
  brand: { name: 'Acme Kitchen', slug: 'AcmeKitchen' },
  locations: [{ city: 'Leeds', state: 'England', country: 'United Kingdom' }],
  publishTime: '2026-12-01T10:00:00Z',
});

test('harri fetch reads one search page for a positive fractional ctx.maxPages', async () => {
  const searches = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      if (url.includes('/profile/slug/')) return PROFILE;
      searches.push({ url, body: JSON.parse(opts.body) });
      return { data: { hits: 5000, results: Array.from({ length: 100 }, (_, i) => row(100000 + i)) } };
    },
  };
  const jobs = await harri.fetch(ENTRY, ctx);
  assert.equal(searches.length, 1);
  assert.equal(jobs.length, 100);
});
