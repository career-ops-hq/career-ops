// tests/amazon-api-careers-url-fallback.test.mjs — a malformed, non-string or
// foreign `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import amazon from '../providers/amazon.mjs';

const CAREERS = 'https://www.amazon.jobs/en/search';

test('detect falls back to careers_url when api is foreign, malformed, non-string, non-http or credentialed', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    ['https://www.amazon.jobs/en/search'],
    { url: 'https://www.amazon.jobs/en/search' },
    'ftp://www.amazon.jobs/en/search',
    'https://user:pass@www.amazon.jobs/en/search',
    'https://www.amazon.jobs:8443/en/search',
  ]) {
    assert.deepEqual(
      amazon.detect({ name: 'Amazon', api, careers_url: CAREERS }),
      { url: CAREERS },
      `api=${JSON.stringify(api)}`,
    );
  }
});

test('a valid api still wins over careers_url', () => {
  const api = 'https://www.amazon.jobs/en/search?base_query=engineer';
  assert.deepEqual(amazon.detect({ name: 'Amazon', api, careers_url: CAREERS }), { url: api });
});

test('no valid candidate still returns null', () => {
  assert.equal(amazon.detect({ name: 'X', api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(amazon.detect({ name: 'X', api: 'https://example.com/x' }), null);
});
