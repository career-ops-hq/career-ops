import test from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveConfig } from '../providers/successfactors-classic.mjs';
const GOOD = 'https://career5.successfactors.eu/career?company=Naturgy';
const expected = { origin: 'https://career5.successfactors.eu', company: 'Naturgy', searchPage: '/career?company=Naturgy&navBarLevel=JOB_SEARCH' };
test('foreign api does not hide a valid careers_url', () => {
  assert.deepEqual(resolveConfig({ api: 'https://api.example.com/jobs', careers_url: GOOD }), expected);
  assert.deepEqual(provider.detect({ api: 'https://api.example.com/jobs', careers_url: GOOD }), { url: GOOD });
});
test('malformed api does not hide a valid careers_url', () => {
  assert.deepEqual(resolveConfig({ api: 'not a url', careers_url: GOOD }), expected);
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: GOOD }), { url: GOOD });
});
test('valid api still wins and invalid input returns null', () => {
  const other = 'https://career12.successfactors.com/career?company=Acme';
  assert.deepEqual(resolveConfig({ api: other, careers_url: GOOD }).company, 'Acme');
  assert.deepEqual(provider.detect({ api: other }), { url: other });
  assert.equal(resolveConfig({ api: 'https://career5.successfactors.eu/other' }), null);
  assert.equal(resolveConfig({}), null);
  assert.equal(provider.detect({}), null);
});
