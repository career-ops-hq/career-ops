// A positive fractional ctx.maxPages (a health-probe bound such as 0.5)
// must read one list page. Before the fix, smartrecruiters only
// recognised integer bounds, so 0.5 walked every page of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import smartrecruiters from '../../providers/smartrecruiters.mjs';

const ENTRY = { name: 'Acme', careers_url: 'https://careers.smartrecruiters.com/acme' };

test('smartrecruiters fetch reads one list page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return {
        content: Array.from({ length: 100 }, (_, i) => ({ id: `p1-${i}`, name: `Role ${i}` })),
        totalFound: 5000,
      };
    },
  };
  const jobs = await smartrecruiters.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 100);
});


test('smartrecruiters fractional-bound probe skips detail enrichment', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      if (url.includes('/postings/')) return { jobAd: { sections: { jobDescription: '<p>Detail</p>' } } };
      return {
        content: Array.from({ length: 100 }, (_, i) => ({ id: `p1-${i}`, name: `Role ${i}` })),
        totalFound: 5000,
      };
    },
  };
  const jobs = await smartrecruiters.fetch({ ...ENTRY, smartrecruiters: { fetchDetails: true } }, ctx);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/postings?'));
  assert.equal(jobs.length, 100);
});

test('smartrecruiters real scan still enriches details when fetchDetails is on', async () => {
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      if (url.includes('/postings/')) return { jobAd: { sections: { jobDescription: '<p>Detail</p>' } } };
      return {
        content: [{ id: 'p1-0', name: 'Role 0' }],
        totalFound: 1,
      };
    },
  };
  const jobs = await smartrecruiters.fetch({ ...ENTRY, smartrecruiters: { fetchDetails: true, detailLimit: 5 } }, ctx);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('/postings/p1-0'));
  assert.equal(jobs.length, 1);
});
