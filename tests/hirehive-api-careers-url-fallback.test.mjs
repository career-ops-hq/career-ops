import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/hirehive.mjs';

const BOARD = 'https://acme.hirehive.com/';
const OTHER = 'https://other.hirehive.com/';
const ACME_JOBS = { url: 'https://acme.hirehive.com/api/v2/jobs' };

test('detect falls back to a valid hirehive careers_url when api is not a tenant board', () => {
  assert.deepEqual(provider.detect({ api: 'https://app.hirehive.com/jobs', careers_url: BOARD }), ACME_JOBS);
  assert.deepEqual(provider.detect({ api: 'https://example.com/jobs', careers_url: BOARD }), ACME_JOBS);
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BOARD }), ACME_JOBS);
  assert.deepEqual(provider.detect({ api: 'http://acme.hirehive.com/', careers_url: BOARD }), ACME_JOBS);
});

test('a valid hirehive api still wins, and api-only entries still detect', () => {
  assert.deepEqual(provider.detect({ api: OTHER, careers_url: BOARD }), { url: 'https://other.hirehive.com/api/v2/jobs' });
  assert.deepEqual(provider.detect({ api: BOARD }), ACME_JOBS);
});

test('an entry with no valid hirehive candidate is not detected', () => {
  assert.equal(provider.detect({ api: 'https://www.hirehive.com/', careers_url: 'https://example.com/' }), null);
  assert.equal(provider.detect({}), null);
});

test('fetch reads the careers_url tenant when api is not a hirehive tenant', async () => {
  const urls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      urls.push(url);
      return { items: [], meta: { has_next_page: false } };
    },
  };
  const jobs = await provider.fetch({ name: 'Acme', api: 'https://app.hirehive.com/jobs', careers_url: BOARD }, ctx);
  assert.deepEqual(jobs, []);
  assert.ok(urls[0].startsWith('https://acme.hirehive.com/api/v2/jobs'));
});
