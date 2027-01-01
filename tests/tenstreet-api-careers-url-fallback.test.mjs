// tests/tenstreet-api-careers-url-fallback.test.mjs — a malformed or foreign
// `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/tenstreet.mjs';

const BOARD = 'https://pulse.tenstreet.com/share_app_index.php?company_id=99';
const OTHER = 'https://pulse.tenstreet.com/share_app_index.php?company_id=7';
const ACME = { url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=99' };

test('detect falls back to a valid pulse careers_url when api is not a tenstreet board', () => {
  assert.deepEqual(provider.detect({ api: 'https://example.com/jobs', careers_url: BOARD }), ACME);
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BOARD }), ACME);
  assert.deepEqual(provider.detect({ api: 'http://pulse.tenstreet.com/share_app_index.php?company_id=99', careers_url: BOARD }), ACME);
  assert.deepEqual(provider.detect({ api: 'https://pulse.tenstreet.com/share_app_index.php', careers_url: BOARD }), ACME);
});

test('a valid api still wins, and api-only entries still detect', () => {
  assert.deepEqual(provider.detect({ api: OTHER, careers_url: BOARD }), { url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=7' });
  assert.deepEqual(provider.detect({ api: BOARD }), ACME);
});

test('an entry with no valid company id is not detected', () => {
  assert.equal(provider.detect({ api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(provider.detect({}), null);
});

test('fetch reads the careers_url company id when api is not a tenstreet board', async () => {
  const urls = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async (url) => {
      urls.push(url);
      return '<span id="carrier_detail_company_name">Acme Freight</span>';
    },
  };
  const jobs = await provider.fetch({ name: 'Acme', api: 'https://example.com/jobs', careers_url: BOARD }, ctx);
  assert.deepEqual(jobs, []);
  assert.equal(urls[0], 'https://pulse.tenstreet.com/share_app_index.php?company_id=99');
});
