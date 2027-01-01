// tests/rexx-api-fallback.test.mjs — an invalid `api` value must not hide a
// valid `careers_url` on a rexx portal entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveListUrl } from '../providers/rexx.mjs';

const LIST = 'https://jobs.acme.example/stellenangebote.html';

test('rexx: malformed api falls back to careers_url', () => {
  assert.deepEqual(resolveListUrl({ api: 'not a url', careers_url: LIST }), {
    host: 'jobs.acme.example',
    listUrl: LIST,
  });
});

test('rexx: http api falls back to careers_url', () => {
  assert.equal(resolveListUrl({ api: 'http://jobs.acme.example/jobs.html', careers_url: LIST })?.listUrl, LIST);
});

test('rexx: api on a non-public host falls back to careers_url', () => {
  assert.equal(resolveListUrl({ api: 'https://localhost/jobs.html', careers_url: LIST })?.listUrl, LIST);
  assert.equal(resolveListUrl({ api: 'https://169.254.169.254/latest/', careers_url: LIST })?.listUrl, LIST);
});

test('rexx: a valid api still wins over careers_url', () => {
  assert.equal(resolveListUrl({ api: 'https://jobs.acme.example/job-offers.html', careers_url: LIST })?.listUrl, 'https://jobs.acme.example/job-offers.html');
});

test('rexx: non-string api falls back; nothing valid returns null', () => {
  assert.equal(resolveListUrl({ api: 42, careers_url: LIST })?.listUrl, LIST);
  assert.equal(resolveListUrl({ api: 'not a url', careers_url: 'http://jobs.acme.example/' }), null);
  assert.equal(resolveListUrl(null), null);
});
