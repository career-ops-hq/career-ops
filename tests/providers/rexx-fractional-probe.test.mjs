// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) is a
// probe. Before the fix, rexx checked Number.isInteger(ctx?.maxPages), so 0.5
// was read as a real scan and the walk requested every page entryMaxPages
// allowed and read the Atom feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import rexx from '../../providers/rexx.mjs';

const pageHtml = (n) => `<html><body><div id="joboffers">`
  + `<article class="joboffer_container"><a href="https://jobs.acme.com/role-${n}-j${n}00.html">Role ${n}</a>`
  + `<span class="job_standort">Berlin</span></article></div></body></html>`;

test('rexx fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      const start = Number(new URL(url).searchParams.get('start') ?? 0);
      return pageHtml(start / 1 + 1);
    },
  };
  const entry = {
    name: 'Acme',
    provider: 'rexx',
    careers_url: 'https://jobs.acme.com/stellenangebote.html',
    max_pages: 5,
  };
  const jobs = await rexx.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 1');
});
