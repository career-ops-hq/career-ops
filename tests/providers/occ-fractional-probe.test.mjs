// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, occ checked Number.isInteger(ctx?.maxPages),
// so 0.5 was not taken as a probe and maxPages fell to the entry cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import occ from '../../providers/occ.mjs';

const card = (page, i) => `<div class="card-job-offer" data-id='${page * 1000 + i}'>`
  + `<h2>Role ${page}-${i}</h2><div class="h-[21px]"><span>Acme</span></div>`
  + `<div class="no-alter-loc-text"><p>Monterrey</p></div></div>`;

const pageHtml = (page) => `<html><body>${Array.from({ length: 20 }, (_, i) => card(page, i)).join('')}</body></html>`;

test('occ fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      const m = /-pagina-(\d+)\//.exec(url);
      return pageHtml(m ? Number(m[1]) : 1);
    },
  };
  const entry = { name: 'OCC', provider: 'occ', queries: ['automatizacion'], max_pages: 4 };
  const jobs = await occ.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 20);
  assert.equal(jobs[0].title, 'Role 1-0');
});
