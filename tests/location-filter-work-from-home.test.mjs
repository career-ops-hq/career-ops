import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';

const chicagoOrRemoteUs = {
  always_allow: ['Chicago', 'Illinois', 'IL'],
  allow: ['Remote', 'Chicago', 'Illinois', 'IL'],
  block_hard: ['Canada'],
};

test('an allow list with Remote also admits a US "Work from Home" label', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const loc of ['Work from Home, United States', 'Work From Home - US', 'Work from Home', 'Work From Home United States']) {
    assert.equal(accepts(loc, '', 'Director'), true, loc);
  }
});

test('Work from Home still rejects places outside the US', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const loc of ['Work from Home, Germany', 'Work from Home - Hong Kong', 'Work from Home, Canada']) {
    assert.equal(accepts(loc, '', 'Director'), false, loc);
  }
});

test('without a Remote allow token, Work from Home is not admitted', () => {
  const accepts = buildLocationFilter({ allow: ['Chicago', 'Illinois', 'IL'] });
  assert.equal(accepts('Work from Home, United States', '', 'Director'), false);
});

test('onsite elsewhere in the US is still rejected', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  assert.equal(accepts('United States', '', 'Director'), false);
  assert.equal(accepts('New York, NY', '', 'Director'), false);
});
