// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) is a
// probe. Before the fix, hrlab checked Number.isInteger(ctx?.maxPages), so 0.5
// was not taken as a probe bound and the walk ran the opt-in detail enrichment
// the probe exists to skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import hrlab from '../../providers/hrlab.mjs';

const LIST = '<html>hrlab <a href="/en/jobs/acme/123"><h3>Role One</h3></a></html>';

 test('hrlab fetch skips detail enrichment for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      if (calls.length === 1) return LIST;
      return '<html><article><b>Location</b><span>Berlin</span><p>Text</p></article></html>';
    },
  };
  const entry = { name: 'Acme', careers_url: 'https://app.hrlab.de/en/jobs/acme', hrlab: { fetchDetails: true } };
  const jobs = await hrlab.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
