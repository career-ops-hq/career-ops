// tests/justjoin-api-careers-url-fallback.test.mjs — a malformed, non-string or
// foreign `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import justjoin from '../providers/justjoin.mjs';

const CAREERS = 'https://justjoin.it/job-offers/all-locations';

test('detect falls back to careers_url when api is foreign, malformed, non-string, http or a bad path', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    ['https://justjoin.it/job-offers/x'],
    { url: 'https://justjoin.it/job-offers/x' },
    'http://justjoin.it/job-offers/x',
    'https://justjoin.it/api/candidate-api/offers/count',
  ]) {
    assert.deepEqual(
      justjoin.detect({ name: 'JustJoin', api, careers_url: CAREERS }),
      { url: CAREERS },
      `api=${JSON.stringify(api)}`,
    );
  }
});

test('a valid api still wins over careers_url', () => {
  const api = 'https://justjoin.it/job-offers/engineering';
  assert.deepEqual(justjoin.detect({ name: 'JustJoin', api, careers_url: CAREERS }), { url: api });
});

test('no valid candidate still returns null', () => {
  assert.equal(justjoin.detect({ name: 'X', api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(justjoin.detect({ name: 'X', api: 'https://example.com/x' }), null);
});

test('fetch requests the offers API for the careers_url when api is foreign', async () => {
  const calls = [];
  const ctx = {
    transport: 'http',
    fetchJson: async (url) => {
      calls.push(url);
      return { data: [{ slug: 'acme-dev', title: 'Developer', companyName: 'Acme' }], meta: {} };
    },
    fetchText: async () => { throw new Error('fetchText should not be called'); },
  };
  const jobs = await justjoin.fetch({ name: 'JustJoin', api: 'https://example.com/careers', careers_url: CAREERS, max_pages: 1 }, ctx);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith('https://justjoin.it/api/candidate-api/offers?'), calls[0]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Developer');
});
