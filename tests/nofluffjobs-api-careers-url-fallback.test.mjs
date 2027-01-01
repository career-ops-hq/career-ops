// tests/nofluffjobs-api-careers-url-fallback.test.mjs — a malformed, non-string
// or foreign `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import nofluffjobs from '../providers/nofluffjobs.mjs';

const CAREERS = 'https://nofluffjobs.com/pl';

test('detect falls back to careers_url when api is foreign, malformed, non-string or http', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    ['https://nofluffjobs.com/pl'],
    { url: 'https://nofluffjobs.com/pl' },
    'http://nofluffjobs.com/pl',
  ]) {
    assert.deepEqual(
      nofluffjobs.detect({ name: 'NoFluff', api, careers_url: CAREERS }),
      { url: 'https://nofluffjobs.com/pl' },
      `api=${JSON.stringify(api)}`,
    );
  }
});

test('a valid api still wins over careers_url', () => {
  const api = 'https://nofluffjobs.com/pl/backend';
  assert.deepEqual(nofluffjobs.detect({ name: 'NoFluff', api, careers_url: CAREERS }), { url: api });
});

test('no valid candidate still returns null', () => {
  assert.equal(nofluffjobs.detect({ name: 'X', api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(nofluffjobs.detect({ name: 'X', api: 'https://example.com/x' }), null);
});

test('fetch requests the search API for the careers_url when api is foreign', async () => {
  const calls = [];
  const ctx = {
    transport: 'http',
    fetchJson: async (url) => {
      calls.push(url);
      return { postings: [{ title: 'Developer', name: 'Acme', url: 'acme-dev', posted: 1767225600000 }], totalPages: 1 };
    },
    fetchText: async () => { throw new Error('fetchText should not be called'); },
  };
  const jobs = await nofluffjobs.fetch({ name: 'NoFluff', api: 'https://example.com/careers', careers_url: CAREERS, max_pages: 1 }, ctx);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith('https://nofluffjobs.com/api/search/posting?'), calls[0]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Developer');
});
