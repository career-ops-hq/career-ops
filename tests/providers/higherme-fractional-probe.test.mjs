// A positive fractional ctx.maxPages (a health-probe bound such as 0.5)
// must read one page. Before the fix, higherme only recognised integer
// bounds, so 0.5 was not taken as a probe bound at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import higherme from '../../providers/higherme.mjs';

const ENTRY = { name: 'ExampleCo', careers_url: 'https://app.higherme.com/careers/acme' };
const row = (id) => ({
  id: String(id),
  attributes: { title: `Role ${id}`, status: 'published', hide_job_from_search_engines: false },
  relations: { location: { attributes: { city: 'Springfield', state: { name: 'Illinois' }, country: { name: 'United States' } } } },
});

test('higherme fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return { data: Array.from({ length: 100 }, (_, i) => row(i)), meta: { current_page: 1, last_page: 50, total: 5000 } };
    },
  };
  const jobs = await higherme.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 100);
  assert.equal(jobs[0].title, 'Role 0');
});
