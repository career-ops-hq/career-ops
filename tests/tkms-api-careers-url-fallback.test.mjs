// tests/tkms-api-careers-url-fallback.test.mjs — a malformed or foreign `api`
// must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import tkms, { resolveConfig } from '../providers/tkms.mjs';

const BOARD = 'https://jobs.tkmsgroup.com/en';

test('resolveConfig falls back to careers_url when api is not a TKMS host', () => {
  const cfg = resolveConfig({
    api: 'https://example.com/careers',
    careers_url: BOARD,
    tkms: { subclient: 'tkms', locale: 'de' },
  });
  assert.equal(cfg?.origin, 'https://jobs.tkmsgroup.com');
  assert.equal(cfg?.queryApi, 'https://jobs.tkmsgroup.com/api/filter/query');
  assert.equal(cfg?.locale, 'de');
});

test('a malformed or non-https api falls back to a valid careers_url', () => {
  for (const api of ['not a url', 'http://jobs.tkmsgroup.com/en', 'https://jobs.tkmsgroup.com.evil.com/x']) {
    const cfg = resolveConfig({ api, careers_url: BOARD });
    assert.equal(cfg?.origin, 'https://jobs.tkmsgroup.com', `api=${api}`);
  }
});

test('a valid api still wins over careers_url', () => {
  const cfg = resolveConfig({ api: BOARD, careers_url: 'https://other.example/board' });
  assert.equal(cfg?.origin, 'https://jobs.tkmsgroup.com');
  assert.equal(cfg?.subclient, 'tkms');
});

test('detect reports a valid careers_url when api is unusable', () => {
  assert.deepEqual(
    tkms.detect({ api: 'https://other.example/x', careers_url: BOARD }),
    { url: BOARD },
  );
  assert.equal(tkms.detect({ api: 'https://other.example/x', careers_url: 'https://other.example/y' }), null);
});

test('fetch reads the careers_url board when api is foreign', async () => {
  let requested = null;
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      requested = url;
      return { totalHits: 1, nextPage: null, jobs: [{ data: { id: '1', title: 'Job', city: 'Kiel', country: 'Germany' } }] };
    },
  };
  const jobs = await tkms.fetch({ name: 'TKMS', api: 'https://other.example/x', careers_url: BOARD }, ctx);
  assert.equal(requested, 'https://jobs.tkmsgroup.com/api/filter/query');
  assert.equal(jobs.length, 1);
});

test('no valid candidate still returns null', () => {
  assert.equal(resolveConfig({ api: 'https://other.example/x', careers_url: 'http://jobs.tkmsgroup.com/en' }), null);
});
