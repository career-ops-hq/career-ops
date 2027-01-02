// tests/providers/workplace-type-onsite-label.test.mjs
// "On Site" and "In Office" are the same whole labels as "Onsite"/"On-site".
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { normalizeWorkplaceType } = await import(new URL('../../providers/_workplace-type.mjs', import.meta.url).href);

test('spaced English onsite labels normalize to onsite', () => {
  assert.equal(normalizeWorkplaceType('On Site'), 'onsite');
  assert.equal(normalizeWorkplaceType('on site'), 'onsite');
  assert.equal(normalizeWorkplaceType('In Office'), 'onsite');
  assert.equal(normalizeWorkplaceType('In-Office'), 'onsite');
  assert.equal(normalizeWorkplaceType('  On Site  '), 'onsite');
});

test('exact and localized labels keep their mapping', () => {
  assert.equal(normalizeWorkplaceType('Onsite'), 'onsite');
  assert.equal(normalizeWorkplaceType('on-site'), 'onsite');
  assert.equal(normalizeWorkplaceType('Remote'), 'remote');
  assert.equal(normalizeWorkplaceType('Híbrido'), 'hybrid');
  assert.equal(normalizeWorkplaceType('Homeoffice nach Absprache'), undefined);
  assert.equal(normalizeWorkplaceType('On Site or Remote'), undefined);
});
