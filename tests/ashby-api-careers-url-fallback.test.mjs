import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/ashby.mjs';

const DERIVED_ACME = 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true';

test('detect falls back to careers_url when api is malformed', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: 'https://jobs.ashbyhq.com/acme' }), { url: DERIVED_ACME });
});

test('detect falls back to careers_url when api is not an Ashby api host', () => {
  assert.deepEqual(
    provider.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://jobs.ashbyhq.com/acme' }),
    { url: DERIVED_ACME },
  );
  assert.deepEqual(
    provider.detect({ api: 'https://jobs.ashbyhq.com/other', careers_url: 'https://jobs.ashbyhq.com/acme' }),
    { url: DERIVED_ACME },
  );
});

test('a valid Ashby api still wins over careers_url', () => {
  const api = 'https://api.ashbyhq.com/posting-api/job-board/other?includeCompensation=true';
  assert.deepEqual(provider.detect({ api, careers_url: 'https://jobs.ashbyhq.com/acme' }), { url: api });
});

test('no valid candidate still returns null', () => {
  assert.equal(provider.detect({ api: 'https://example.com/jobs', careers_url: 'https://example.com/careers' }), null);
  assert.equal(provider.detect({}), null);
});
