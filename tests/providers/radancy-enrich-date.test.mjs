import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/radancy.mjs';

const url = 'https://jobs.citi.com/job/london/analyst/287/104765113104';
const page = (o) => `<html><script type="application/ld+json">${JSON.stringify(o)}</script></html>`;

test('radancy.enrichDate sets postedAt from the posting page datePosted', async () => {
  const job = { url };
  let asked;
  await provider.enrichDate(job, { fetchText: async (u) => { asked = u; return page({ '@type': 'JobPosting', datePosted: '2026-12-18' }); } });
  assert.equal(job.postedAt, Date.parse('2026-12-18'));
  assert.equal(asked, url);
});

test('radancy.enrichDate inverse: a page without datePosted is rejected and the job stays undated', async () => {
  const job = { url };
  await provider.enrichDate(job, { fetchText: async () => page({ '@type': 'JobPosting', dateModified: '2026-12-18' }) });
  assert.equal(job.postedAt, undefined);
});

test('radancy.enrichDate retries one flaky detail read and still dates the posting', async () => {
  const job = { url };
  let calls = 0;
  const ctx = {
    fetchText: async () => { calls++; if (calls === 1) throw Object.assign(new Error('503'), { status: 503 }); return page({ '@type': 'JobPosting', datePosted: '2026-12-18' }); },
    sleep: async () => {},
  };
  await provider.enrichDate(job, ctx);
  assert.equal(job.postedAt, Date.parse('2026-12-18'));
  assert.equal(calls, 2);
});
