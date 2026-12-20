// tests/ashby-embed-encoded-board.test.mjs — the opt-in Ashby embed source
// reads the board a percent-encoded careers_url names.
//
// An Ashby board id can hold a space (jobs.ashbyhq.com/hippocratic%20ai). The
// embed source took the careers_url's first path segment as written, still
// encoded, and buildEmbedUrl() encoded it again: the request went to
// jobs.ashbyhq.com/hippocratic%2520ai, a board named "hippocratic%20ai", which
// Ashby answers with jobBoard: null, so the scan reported the slug as missing.
// Posting links were built from the same double-encoded slug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ashby from '../providers/ashby.mjs';

const ID = 'c7509615-34bb-4ca8-b6a0-adbdb63f6c1a';
const html = `<!doctype html><script>window.__appData = ${JSON.stringify({
  organization: { name: 'Hippocratic AI' },
  jobBoard: { jobPostings: [{ id: ID, title: 'Software Engineer', locationName: 'Remote' }] },
})};</script>`;

function recording() {
  const calls = [];
  const ctx = {
    transport: 'http',
    sleep: async () => {},
    fetchText: async (url) => { calls.push(url); return html; },
    fetchJson: async (url) => { calls.push(url); return { jobs: [] }; },
  };
  return { calls, ctx };
}

const ENTRY = { name: 'Hippocratic AI', careers_url: 'https://jobs.ashbyhq.com/hippocratic%20ai', ashby: { embed: true } };

test('detect() names the embed page of the board an encoded careers_url names', () => {
  assert.deepEqual(ashby.detect(ENTRY), { url: 'https://jobs.ashbyhq.com/hippocratic%20ai?embed=js' });
});

test('fetch() requests that board once and links postings under it', async () => {
  const { calls, ctx } = recording();
  const jobs = await ashby.fetch(ENTRY, ctx);
  assert.deepEqual(calls, ['https://jobs.ashbyhq.com/hippocratic%20ai?embed=js']);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, `https://jobs.ashbyhq.com/hippocratic%20ai/${ID}`);
});

test('the embed source keeps a board id\'s case', async () => {
  const { calls, ctx } = recording();
  await ashby.fetch({ name: 'Aleph Alpha', careers_url: 'https://jobs.ashbyhq.com/AlephAlpha', ashby: { embed: true } }, ctx);
  assert.deepEqual(calls, ['https://jobs.ashbyhq.com/AlephAlpha?embed=js']);
});

test('ashby.board stays as written, and the posting API path is unchanged', () => {
  assert.deepEqual(
    ashby.detect({ name: 'Hippocratic AI', careers_url: 'https://www.example.com/careers', ashby: { embed: true, board: 'hippocratic ai' } }),
    { url: 'https://jobs.ashbyhq.com/hippocratic%20ai?embed=js' },
  );
  assert.deepEqual(
    ashby.detect({ name: 'Hippocratic AI', careers_url: 'https://jobs.ashbyhq.com/hippocratic%20ai' }),
    { url: 'https://api.ashbyhq.com/posting-api/job-board/hippocratic%20ai?includeCompensation=true' },
  );
});
