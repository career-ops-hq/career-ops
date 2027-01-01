// tests/beesite-api-careers-url-fallback.test.mjs — a malformed or foreign
// `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import beesite, { resolveConfig } from '../providers/beesite.mjs';

const BOARD = 'https://jobs.mercedes-benz.app.beesite.de';

test('resolveConfig falls back to careers_url when api is not a beesite host', () => {
  const cfg = resolveConfig({ api: 'https://example.com/careers', careers_url: BOARD });
  assert.equal(cfg?.searchApi, 'https://jobs.mercedes-benz.app.beesite.de/search');
  assert.equal(cfg?.languageCode, 'EN');
});

test('a malformed or foreign api falls back to a valid careers_url', () => {
  for (const api of ['not a url', 'https://example.com/x', 'ftp://acme.app.beesite.de', 'https://beesite.de.evil.com/x']) {
    const cfg = resolveConfig({ api, careers_url: BOARD });
    assert.equal(cfg?.searchApi, 'https://jobs.mercedes-benz.app.beesite.de/search', `api=${api}`);
  }
});

test('a valid api still wins over careers_url', () => {
  const cfg = resolveConfig({ api: 'https://acme.app.beesite.de', careers_url: BOARD });
  assert.equal(cfg?.searchApi, 'https://acme.app.beesite.de/search');
});

test('detect reports a valid careers_url when api is unusable', () => {
  assert.deepEqual(
    beesite.detect({ api: 'https://example.com/careers', careers_url: BOARD }),
    { url: BOARD },
  );
  assert.equal(beesite.detect({ api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
});

test('fetch reads the careers_url host when api is foreign', async () => {
  let requested = null;
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      requested = url;
      return {
        SearchResult: {
          SearchResultCountAll: 1,
          SearchResultItems: [{
            MatchedObjectId: '1',
            MatchedObjectDescriptor: {
              PositionID: 'p1',
              PositionTitle: 'Role',
              PositionURI: 'https://jobs.mercedes-benz.com/x',
              PositionLocation: [{ CityName: 'Bremen' }],
              PublicationStartDate: '2026-07-04',
            },
          }],
        },
      };
    },
  };
  const jobs = await beesite.fetch({ name: 'Mercedes', api: 'https://example.com/x', careers_url: BOARD }, ctx);
  assert.ok(requested?.startsWith('https://jobs.mercedes-benz.app.beesite.de/search?data='));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role');
});

test('no valid candidate still returns null', () => {
  assert.equal(resolveConfig({ api: 'https://example.com/x', careers_url: 'ftp://jobs.mercedes-benz.app.beesite.de' }), null);
});
