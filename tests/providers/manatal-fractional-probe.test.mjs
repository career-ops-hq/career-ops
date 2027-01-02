// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, manatal set probeCap to the raw fractional
// number (0.5), so the 1-based page loop ran zero pages and the board came
// back empty with no page requested at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manatal from '../../providers/manatal.mjs';

const ENTRY = { name: 'Acme', careers_url: 'https://www.careers-page.com/acme' };

test('manatal fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      const page = Number(new URL(url).searchParams.get('page'));
      return {
        count: 1000,
        next: 'https://core.api.manatal.com/open/v3/career-page/acme/jobs/?page=2',
        results: Array.from({ length: 100 }, (_, i) => ({
          id: page * 1000 + i + 1,
          hash: `h${page}-${i}`,
          position_name: `Role ${page}-${i}`,
          description: '',
          location_display: 'Remote',
        })),
      };
    },
  };
  const jobs = await manatal.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]).searchParams.get('page'), '1');
  assert.equal(jobs.length, 100);
  assert.equal(jobs[0].title, 'Role 1-0');
});
