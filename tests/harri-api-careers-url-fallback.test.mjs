import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/harri.mjs';

const BOARD = 'https://harri.com/AcmeKitchen';
const OTHER_BOARD = 'https://harri.com/OtherBrand';
const GATEWAY = 'https://gateway.harri.com/AcmeKitchen';

test('detect falls back to a valid harri careers_url when api is not a harri board', () => {
  assert.deepEqual(provider.detect({ api: GATEWAY, careers_url: BOARD }), { url: BOARD });
  assert.deepEqual(provider.detect({ api: 'https://example.com/AcmeKitchen', careers_url: BOARD }), { url: BOARD });
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BOARD }), { url: BOARD });
  assert.deepEqual(provider.detect({ api: 'http://harri.com/AcmeKitchen', careers_url: BOARD }), { url: BOARD });
});

test('a valid harri api still wins, and api-only entries still detect', () => {
  assert.deepEqual(provider.detect({ api: OTHER_BOARD, careers_url: BOARD }), { url: OTHER_BOARD });
  assert.deepEqual(provider.detect({ api: BOARD }), { url: BOARD });
});

test('an entry with no valid harri candidate is not detected', () => {
  assert.equal(provider.detect({ api: 'https://example.com/AcmeKitchen', careers_url: 'https://harri.com/jobs' }), null);
  assert.equal(provider.detect({}), null);
});

test('fetch reads the careers_url board when api is not a harri board', async () => {
  const urls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      urls.push(url);
      if (url.includes('/profile/slug/')) return { data: { id: 7, type: 'brand', is_archived: false } };
      return { data: { hits: 0, results: [] } };
    },
  };
  const jobs = await provider.fetch({ name: 'Acme', api: GATEWAY, careers_url: BOARD }, ctx);
  assert.deepEqual(jobs, []);
  assert.ok(urls[0].endsWith('/profile/slug/AcmeKitchen'));
});
