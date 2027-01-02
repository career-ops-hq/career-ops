// tests/providers/applicantstack-fractional-probe.test.mjs — a positive
// fractional caller page bound (ctx.maxPages) is the narrowest walk: one page
// (the shared rule in _page-bound.mjs, #10656), not zero pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/applicantstack.mjs';

const HOST = 'acme-example.applicantstack.com';
const PAGE = `<!DOCTYPE html><html><head><link href="https://${HOST}/links/x.css"></head><body><table id="data-table"><thead><tr><th>Title</th><th>Location</th></tr></thead><tbody><tr><td><a href="https://${HOST}/x/detail/a1">Line Technician</a></td><td>Springfield, IL</td></tr></tbody></table><div class="tablepager">Showing 1 - 1 of 1</div></body></html>`;

test('a fractional ctx.maxPages (0.5) reads one page instead of zero pages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => { calls.push(url); return PAGE; },
  };
  const jobs = await provider.fetch({ name: 'Acme Example', careers_url: `https://${HOST}/x/openings` }, ctx);
  assert.deepEqual(calls, [`https://${HOST}/x/openings`]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Line Technician');
  assert.equal(jobs.truncated, undefined);
});
