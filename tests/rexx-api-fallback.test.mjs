// Regression: a malformed, non-https or non-public `api` value no longer
// hides a valid `careers_url` for the rexx provider; a valid public https
// `api` still wins.
// Run: node --test tests/rexx-api-fallback.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import rexx, { resolveListUrl } from '../providers/rexx.mjs';

const LIST = 'https://jobs.acme.example/stellenangebote.html';

test('a valid public https api still wins over careers_url', () => {
  const got = resolveListUrl({ api: 'https://jobs.acme.example/job-offers.html', careers_url: 'https://www.acme.example/careers' });
  assert.deepEqual(got, { host: 'jobs.acme.example', listUrl: 'https://jobs.acme.example/job-offers.html' });
});

test('an http, malformed or non-public api falls back to careers_url', () => {
  for (const api of [
    'http://jobs.acme.example/job-offers.html',
    'not a url',
    'https://localhost/job-offers.html',
    'https://127.0.0.1/job-offers.html',
    'https://intranet/',
    '   ',
    42,
  ]) {
    assert.deepEqual(resolveListUrl({ api, careers_url: LIST }), { host: 'jobs.acme.example', listUrl: LIST }, `api=${JSON.stringify(api)}`);
  }
});

test('careers_url is still read when api is absent and the default page applies', () => {
  assert.deepEqual(resolveListUrl({ careers_url: 'https://jobs.acme.example/' }), { host: 'jobs.acme.example', listUrl: LIST });
});

test('a valid api is used when careers_url is unusable, and null when both are', () => {
  assert.deepEqual(resolveListUrl({ api: 'https://jobs.acme.example/job-offers.html', careers_url: 'http://jobs.acme.example/' }), { host: 'jobs.acme.example', listUrl: 'https://jobs.acme.example/job-offers.html' });
  assert.equal(resolveListUrl({ api: 'not a url', careers_url: 'https://localhost/' }), null);
  assert.equal(resolveListUrl({ api: 'https://127.0.0.1/', careers_url: 'http://jobs.acme.example/' }), null);
});

test('fetch reads careers_url when api is malformed', async () => {
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return '<div id="joboffers"></div>';
    },
  };
  const jobs = await rexx.fetch({ name: 'Acme', provider: 'rexx', api: 'not a url', careers_url: LIST }, ctx);
  assert.deepEqual(jobs, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, LIST);
});
