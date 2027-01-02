import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/dassault.mjs';
const GOOD = 'https://www.3ds.com/careers/jobs';
test('foreign api does not hide a valid careers_url', () => {
  assert.deepEqual(provider.detect({ api: 'https://api.example.com/jobs', careers_url: GOOD }), { url: GOOD });
});
test('malformed or non-string api does not hide a valid careers_url', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: GOOD }), { url: GOOD });
  assert.deepEqual(provider.detect({ api: ['x'], careers_url: GOOD }), { url: GOOD });
});
test('valid api still wins and invalid input returns null', () => {
  const other = 'https://careers.3ds.com/jobs';
  assert.deepEqual(provider.detect({ api: other, careers_url: GOOD }), { url: other });
  assert.equal(provider.detect({ api: 'https://api.example.com/jobs' }), null);
  assert.equal(provider.detect({ careers_url: 'not a url' }), null);
  assert.equal(provider.detect({}), null);
  assert.equal(provider.detect(null), null);
});
