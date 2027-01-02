import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveListUrl } from '../providers/radancy.mjs';
const GOOD = 'https://careers.example.com/en/search-jobs';
test('malformed or non-string api falls back to a valid careers_url', () => {
  assert.equal(resolveListUrl({ api: 'not a url', careers_url: GOOD }), GOOD);
  assert.equal(resolveListUrl({ api: ['x'], careers_url: GOOD }), GOOD);
});
test('non-http api scheme falls back to a valid careers_url', () => {
  assert.equal(resolveListUrl({ api: 'javascript:alert(1)', careers_url: GOOD }), GOOD);
  assert.equal(resolveListUrl({ api: '  ', careers_url: GOOD }), GOOD);
});
test('valid api still wins and invalid input returns null', () => {
  const other = 'https://jobs.example.org/';
  assert.equal(resolveListUrl({ api: other, careers_url: GOOD }), 'https://jobs.example.org/en/search-jobs');
  assert.equal(resolveListUrl({ api: other }), 'https://jobs.example.org/en/search-jobs');
  assert.equal(resolveListUrl({ api: 'not a url' }), null);
  assert.equal(resolveListUrl({}), null);
});
