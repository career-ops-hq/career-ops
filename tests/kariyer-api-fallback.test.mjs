import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/kariyer.mjs';
const BOARD = 'https://www.kariyer.net/is-ilanlari';
const expected = provider.detect({ careers_url: BOARD });
test('foreign api does not hide a valid careers_url', () => {
  assert.ok(expected);
  assert.deepEqual(provider.detect({ api: 'https://api.example.com/jobs', careers_url: BOARD }), expected);
});
test('malformed api does not hide a valid careers_url', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BOARD }), expected);
});
test('valid api still works and non-board urls still return null', () => {
  assert.deepEqual(provider.detect({ api: BOARD }), expected);
  assert.equal(provider.detect({ api: 'https://api.example.com/jobs' }), null);
  assert.equal(provider.detect({ careers_url: 'https://www.kariyer.net/firma-profil/acme' }), null);
  assert.equal(provider.detect({}), null);
});
