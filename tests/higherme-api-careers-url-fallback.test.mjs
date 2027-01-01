import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/higherme.mjs';

const BOARD = 'https://app.higherme.com/careers/acme';
const OTHER_BOARD = 'https://app.higherme.com/careers/other';

test('detect falls back to a valid higherme careers_url when api is not a higherme board', () => {
  assert.deepEqual(provider.detect({ api: 'https://api.higherme.com/classic/jobs', careers_url: BOARD }), { url: BOARD });
  assert.deepEqual(provider.detect({ api: 'https://example.com/careers/acme', careers_url: BOARD }), { url: BOARD });
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BOARD }), { url: BOARD });
  assert.deepEqual(provider.detect({ api: 'http://app.higherme.com/careers/acme', careers_url: BOARD }), { url: BOARD });
});

test('a valid higherme api still wins, and api-only entries still detect', () => {
  assert.deepEqual(provider.detect({ api: OTHER_BOARD, careers_url: BOARD }), { url: OTHER_BOARD });
  assert.deepEqual(provider.detect({ api: BOARD }), { url: BOARD });
});

test('an entry with no valid higherme candidate is not detected', () => {
  assert.equal(provider.detect({ api: 'https://example.com/careers/acme', careers_url: 'https://app.higherme.com/' }), null);
  assert.equal(provider.detect({}), null);
});

test('fetch reads the careers_url brand when api is not a higherme board', async () => {
  const urls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      urls.push(url);
      return { data: [], meta: { current_page: 1, last_page: 1, total: 0 } };
    },
  };
  const jobs = await provider.fetch({ name: 'Acme', api: 'https://api.higherme.com/classic/jobs', careers_url: BOARD }, ctx);
  assert.deepEqual(jobs, []);
  assert.ok(decodeURIComponent(urls[0]).includes('filters[brand.id]=acme'));
});
