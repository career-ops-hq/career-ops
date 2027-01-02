// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, odoo kept the integer guard
// Number.isInteger(ctx?.maxPages), so 0.5 was not taken as a probe bound at
// all and the walk followed Odoo's pager for every page the entry budget
// allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import odoo from '../../providers/odoo.mjs';

const page = (n) => `<div class="o_website_hr_recruitment">`
  + `<a href="/jobs/role-${n}"><h3>Role ${n}</h3></a>`
  + `<a href="/jobs/page/${n + 1}">Next</a></div>`;

test('odoo fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      const m = /\/page\/(\d+)$/.exec(url);
      return page(m ? Number(m[1]) : 1);
    },
  };
  const jobs = await odoo.fetch({ name: 'Acme', careers_url: 'https://exampleco.odoo.com/jobs' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], 'https://exampleco.odoo.com/jobs');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 1');
});
