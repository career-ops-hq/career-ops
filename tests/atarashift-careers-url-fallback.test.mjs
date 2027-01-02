// Regression tests for providers/atarashift.mjs: a foreign, plain-http or malformed
// careers_url must not hide a valid atarashift.com `api` URL (detect and fetch).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL(join(process.cwd(), 'providers/atarashift.mjs')).href);
const atarashift = mod.default;

const cardHtml =
  '<a href="/jobs/11111111-2222-3333-4444-555555555555">' +
  '<h3>Backend Engineer</h3><span>Acme KK</span><span>01/12/2026</span><span>Tokyo</span></a>';

test('detect() falls back to a valid api when careers_url is on another host', () => {
  assert.deepEqual(
    atarashift.detect({ careers_url: 'https://example.com/careers', api: 'https://atarashift.com/jobs?lang=en' }),
    { url: 'https://atarashift.com/jobs?lang=en' },
  );
});

test('detect() falls back to api when careers_url is plain http or malformed', () => {
  assert.deepEqual(
    atarashift.detect({ careers_url: 'http://atarashift.com/jobs', api: 'https://atarashift.com/jobs' }),
    { url: 'https://atarashift.com/jobs' },
  );
  assert.deepEqual(
    atarashift.detect({ careers_url: 'not a url', api: 'https://atarashift.com/jobs' }),
    { url: 'https://atarashift.com/jobs' },
  );
});

test('explicit provider: atarashift with a foreign careers_url resolves the valid api', () => {
  assert.deepEqual(
    atarashift.detect({
      provider: 'atarashift',
      careers_url: 'https://evil.example.com/jobs',
      api: 'https://atarashift.com/jobs',
    }),
    { url: 'https://atarashift.com/jobs' },
  );
});

test('a valid atarashift careers_url still wins over api', () => {
  assert.deepEqual(
    atarashift.detect({
      careers_url: 'https://atarashift.com/jobs?team=eng',
      api: 'https://atarashift.com/jobs',
    }),
    { url: 'https://atarashift.com/jobs?team=eng' },
  );
});

test('detect() returns null when neither field is an atarashift URL', () => {
  assert.equal(
    atarashift.detect({ careers_url: 'https://example.com/jobs', api: 'http://atarashift.com/jobs' }),
    null,
  );
});

test('fetch() requests the valid api instead of failing on a foreign careers_url', async () => {
  const calls = [];
  const jobs = await atarashift.fetch(
    { careers_url: 'https://evil.example.com/jobs', api: 'https://atarashift.com/jobs' },
    {
      sleep: async () => {},
      fetchText: async (url) => {
        calls.push(url);
        return url.includes('page=1') ? cardHtml : '';
      },
    },
  );
  assert.deepEqual(calls, ['https://atarashift.com/jobs?page=1', 'https://atarashift.com/jobs?page=2']);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Backend Engineer');
});
