// tests/hecklerkoch-api-careers-url-fallback.test.mjs — a malformed or foreign
// `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import test from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveListUrl } from '../providers/hecklerkoch.mjs';

const LIST = 'https://www.heckler-koch.com/de/Karriere/Stellenangebote';

test('resolveListUrl falls back to a valid heckler-koch careers_url when api is not heckler-koch', () => {
  assert.equal(resolveListUrl({ api: 'https://example.com/jobs', careers_url: 'https://www.heckler-koch.com/en/Career' }), LIST);
  assert.equal(resolveListUrl({ api: 'not a url', careers_url: LIST }), LIST);
  assert.equal(resolveListUrl({ api: 'ftp://www.heckler-koch.com/x', careers_url: LIST }), LIST);
});

test('a valid api still wins, and api-only entries still resolve', () => {
  assert.equal(resolveListUrl({ api: 'https://www.heckler-koch.com/en/Stellenangebote', careers_url: LIST }), 'https://www.heckler-koch.com/en/Stellenangebote');
  assert.equal(resolveListUrl({ api: 'https://heckler-koch.com/de/Karriere/Stellenangebote' }), LIST);
});

test('an entry with no valid heckler-koch candidate is not resolved', () => {
  assert.equal(resolveListUrl({ api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(provider.detect({ careers_url: 'https://heckler-koch.com.evil.com/x' }), null);
});

test('detect and fetch use the careers_url when api is not heckler-koch', async () => {
  assert.deepEqual(provider.detect({ api: 'https://example.com/jobs', careers_url: LIST }), { url: LIST });
  const urls = [];
  const jobs = await provider.fetch({ name: 'H&K', api: 'https://example.com/jobs', careers_url: LIST }, {
    fetchText: async (url) => {
      urls.push(url);
      return '<html><a href="https://karriere.heckler-koch.com/jobposting/abc123"><div><h3>Maschineneinrichter</h3></div></a></html>';
    },
  });
  assert.equal(urls[0], LIST);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://karriere.heckler-koch.com/jobposting/abc123');
});
