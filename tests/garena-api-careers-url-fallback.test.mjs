// tests/garena-api-careers-url-fallback.test.mjs — a malformed or foreign
// `api` must not hide a valid `careers_url` from detect().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import garena from '../providers/garena.mjs';

const BOARD = 'https://careers.garena.com/jobs';

test('detect reports a valid careers_url when api is not a Garena host', () => {
  assert.deepEqual(garena.detect({ api: 'https://example.com/careers', careers_url: BOARD }), { url: BOARD });
});

test('detect falls back past a malformed or insecure api', () => {
  for (const api of ['not a url', 'http://careers.garena.com/jobs', 'https://user:pass@careers.garena.com/jobs', 'https://careers.garena.com.evil.com/x']) {
    assert.deepEqual(garena.detect({ api, careers_url: BOARD }), { url: BOARD }, `api=${api}`);
  }
});

test('a valid api still wins over careers_url', () => {
  assert.deepEqual(
    garena.detect({ api: 'https://careers.garena.com/x', careers_url: BOARD }),
    { url: 'https://careers.garena.com/x' },
  );
});

test('detect stays null when neither field is a Garena URL', () => {
  assert.equal(garena.detect({ api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(garena.detect({}), null);
});
