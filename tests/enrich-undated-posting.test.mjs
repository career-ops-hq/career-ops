import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrichUndatedPosting, MAX_FAILED_READS_IN_A_ROW } from '../lib/enrich-undated-posting.mjs';
import { postedAtFromJsonLd } from '../providers/_jsonld-posted.mjs';

const ld = (o) => `<html><script type="application/ld+json">${JSON.stringify(o)}</script></html>`;

test('postedAtFromJsonLd reads datePosted of the JobPosting node, ignoring dateModified', () => {
  const html = ld({ '@type': 'JobPosting', datePosted: '2026-11-02', dateModified: '2026-12-01' });
  assert.equal(postedAtFromJsonLd(html), Date.parse('2026-11-02'));
});

test('postedAtFromJsonLd reads a @graph document and an array', () => {
  assert.equal(postedAtFromJsonLd(ld({ '@graph': [{ '@type': 'WebPage' }, { '@type': 'JobPosting', datePosted: '2026-10-01' }] })), Date.parse('2026-10-01'));
  assert.equal(postedAtFromJsonLd(ld([{ '@type': 'JobPosting', datePosted: '2026-09-01' }])), Date.parse('2026-09-01'));
});

test('postedAtFromJsonLd is undefined without a datePosted or on a bad date', () => {
  assert.equal(postedAtFromJsonLd(ld({ '@type': 'JobPosting', dateModified: '2026-12-01' })), undefined);
  assert.equal(postedAtFromJsonLd(ld({ '@type': 'JobPosting', datePosted: 'soon' })), undefined);
  assert.equal(postedAtFromJsonLd('<html></html>'), undefined);
});

test('enrichUndatedPosting calls enrichDate for an undated job', async () => {
  const job = { url: 'https://x.test/1' };
  let calls = 0;
  const provider = { enrichDate: async (j) => { calls++; j.postedAt = 5; } };
  assert.equal(await enrichUndatedPosting(provider, job, {}), true);
  assert.equal(calls, 1);
  assert.equal(job.postedAt, 5);
});

test('enrichUndatedPosting makes no request for a dated job, a minAgeDays job, a probe, or a provider without the hook', async () => {
  let calls = 0;
  const provider = { enrichDate: async () => { calls++; } };
  await enrichUndatedPosting(provider, { postedAt: 1 }, {});
  await enrichUndatedPosting(provider, { minAgeDays: 30 }, {});
  await enrichUndatedPosting(provider, {}, { maxPages: 1 });
  assert.equal(await enrichUndatedPosting({}, {}, {}), false);
  assert.equal(calls, 0);
});

test('enrichUndatedPosting swallows a failure and leaves the job undated', async () => {
  const job = {};
  const provider = { enrichDate: async () => { throw new Error('504'); } };
  assert.equal(await enrichUndatedPosting(provider, job, {}), false);
  assert.equal(job.postedAt, undefined);
});

test('inverse: a dateModified-only page is rejected, never dated from it', () => {
  const html = ld({ '@type': 'JobPosting', dateModified: '2026-12-01' });
  assert.notEqual(postedAtFromJsonLd(html), Date.parse('2026-12-01'));
});

test('inverse: a provider that throws never rejects out of enrichUndatedPosting', async () => {
  await assert.doesNotReject(enrichUndatedPosting({ enrichDate: async () => { throw new Error('x'); } }, {}, {}));
});

test('postedAtFromJsonLd takes datePosted only from a JobPosting node', () => {
  assert.equal(postedAtFromJsonLd(ld({ '@type': 'Article', datePosted: '2026-01-01' })), undefined);
  assert.equal(postedAtFromJsonLd(ld([{ '@type': 'Article', datePosted: '2026-01-01' }, { '@type': 'JobPosting', datePosted: '2026-12-01' }])), Date.parse('2026-12-01'));
  assert.equal(postedAtFromJsonLd(ld({ '@type': 'https://schema.org/JobPosting', datePosted: '2026-12-02' })), Date.parse('2026-12-02'));
});

test('enrichUndatedPosting stops after failed reads in a row, and an answer resets the count', async () => {
  const run = async (outcomes) => {
    let calls = 0;
    const reads = { failedInARow: 0 };
    const provider = { enrichDate: async () => { const o = outcomes[calls++]; if (o) throw Object.assign(new Error('read'), o); } };
    for (let i = 0; i < outcomes.length; i++) await enrichUndatedPosting(provider, {}, {}, reads);
    return calls;
  };
  const fail = {};
  assert.equal(await run(Array(10).fill(fail)), MAX_FAILED_READS_IN_A_ROW);
  assert.equal(await run([fail, fail, null, fail, fail, null]), 6);
  assert.equal(await run(Array(10).fill({ status: 404 })), 10, 'a posting that is gone is an answer');
  assert.equal(await run(Array(10).fill({ status: 503 })), MAX_FAILED_READS_IN_A_ROW);
});

test('reads.answered tells whether this posting page was read', async () => {
  const reads = { failedInARow: 0 };
  const seen = async (enrichDate, job = {}) => { await enrichUndatedPosting({ enrichDate }, job, {}, reads); return reads.answered; };
  assert.equal(await seen(async () => {}), true);
  assert.equal(await seen(async () => {}, { postedAt: 1 }), false, 'a dated posting is not read');
  assert.equal(await seen(async () => { throw Object.assign(new Error('gone'), { status: 404 }); }), false);
});
