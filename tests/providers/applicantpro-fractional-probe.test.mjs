// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) is a
// probe. Before the fix, applicantpro checked Number.isInteger(ctx?.maxPages),
// so 0.5 was not taken as a probe and the opt-in detail enrichment ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import applicantpro from '../../providers/applicantpro.mjs';

test('applicantpro fetch skips detail enrichment for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return { success: true, data: { jobs: [{ id: 101, title: 'Role One', jobLocation: 'NYC' }], jobCount: 1 } };
    },
    fetchText: async (url) => {
      calls.push(url);
      return '<html><body>detail</body></html>';
    },
  };
  const entry = {
    name: 'Acme',
    careers_url: 'https://acme.applicantpro.com/jobs/',
    applicantpro: { domainId: 5, fetchDetails: true },
  };
  const jobs = await applicantpro.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
