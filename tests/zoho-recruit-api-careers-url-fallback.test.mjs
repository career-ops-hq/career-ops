import test from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveZohoBoard } from '../providers/zoho-recruit.mjs';

const GOOD = 'https://acme.zohorecruit.com/jobs/Careers';
const FOREIGN = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs';

test('resolveZohoBoard falls back to a valid Zoho api when careers_url is another provider', () => {
  assert.deepEqual(resolveZohoBoard({ api: GOOD, careers_url: FOREIGN }), {
    origin: 'https://acme.zohorecruit.com',
    boardUrl: GOOD,
  });
});

test('resolveZohoBoard falls back when careers_url is malformed or not https', () => {
  assert.deepEqual(resolveZohoBoard({ api: GOOD, careers_url: 'not a url' }), {
    origin: 'https://acme.zohorecruit.com',
    boardUrl: GOOD,
  });
  assert.deepEqual(resolveZohoBoard({ api: GOOD, careers_url: 'http://acme.zohorecruit.com/jobs/Careers' }), {
    origin: 'https://acme.zohorecruit.com',
    boardUrl: GOOD,
  });
});

test('detect uses the fallback too', () => {
  assert.deepEqual(provider.detect({ api: GOOD, careers_url: 'https://example.com/careers' }), { url: GOOD });
});

test('a valid Zoho careers_url still wins over api, and api-only entries still work', () => {
  assert.equal(
    resolveZohoBoard({ api: 'https://other.zohorecruit.com/jobs/Careers', careers_url: GOOD }).origin,
    'https://acme.zohorecruit.com',
  );
  assert.deepEqual(resolveZohoBoard({ api: GOOD }), { origin: 'https://acme.zohorecruit.com', boardUrl: GOOD });
});

test('no valid candidate still resolves to null', () => {
  assert.equal(resolveZohoBoard({ api: 'https://example.com/jobs', careers_url: FOREIGN }), null);
  assert.equal(provider.detect({ api: 'not a url' }), null);
});

test('fetch reads the api board when careers_url is foreign', async () => {
  const seen = [];
  const ctx = {
    async fetchText(url) {
      seen.push(url);
      return '<input id="jobs" value="[]">';
    },
  };
  const jobs = await provider.fetch(
    { name: 'Acme', api: GOOD, careers_url: 'https://example.com/careers' },
    ctx,
  );
  assert.deepEqual(seen, [GOOD]);
  assert.deepEqual(jobs, []);
});
