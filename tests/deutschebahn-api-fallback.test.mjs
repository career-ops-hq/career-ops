import test from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveConfig } from '../providers/deutschebahn.mjs';
const GOOD = 'https://db.jobs/service/search/de-de/5441588';
const expected = { origin: 'https://db.jobs', searchBase: 'https://db.jobs/service/search/de-de/5441588' };
test('foreign api does not hide a valid careers_url', () => {
  assert.deepEqual(resolveConfig({ api: 'https://api.example.com/jobs', careers_url: GOOD }), expected);
  assert.deepEqual(provider.detect({ api: 'https://api.example.com/jobs', careers_url: GOOD }), { url: GOOD });
});
test('malformed api does not hide a valid careers_url', () => {
  assert.deepEqual(resolveConfig({ api: 'not a url', careers_url: GOOD }), expected);
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: GOOD }), { url: GOOD });
});
test('valid api still wins and invalid input returns null', () => {
  const other = 'https://db.jobs/1234567';
  assert.equal(resolveConfig({ api: other, careers_url: GOOD }).searchBase, 'https://db.jobs/service/search/de-de/1234567');
  assert.deepEqual(provider.detect({ api: other }), { url: other });
  assert.equal(resolveConfig({ api: 'https://api.example.com/jobs' }), null);
  assert.equal(resolveConfig({}), null);
  assert.equal(provider.detect({}), null);
});
