// tests/location-normalize-mode-chain.test.mjs — a work-mode marker written as
// alternatives ("Hybrid / On-site", "Hybrid or On-site", "Austin, TX (Hybrid/On-site)")
// is the work mode, not a place; hybrid wins when the chain names both.
//
// Run:  node --test tests/location-normalize-mode-chain.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeLocation } from '../lib/location-normalize.mjs';

test('mode alternatives are the work mode, not a location', () => {
  for (const raw of ['Hybrid / On-site', 'On-site / Hybrid', 'Hybrid or On-site', 'Hybrid/On-site']) {
    assert.deepEqual(normalizeLocation(raw), { location: '', workMode: 'hybrid', metro: '' }, raw);
  }
});

test('a place followed by a mode alternative keeps the place', () => {
  assert.deepEqual(normalizeLocation('Austin, TX (Hybrid/On-site)'), {
    location: 'Austin, TX', workMode: 'hybrid', metro: 'Austin, TX',
  });
});

test('parenthesized mode alternatives with place separators keep the place', () => {
  for (const sep of ['|', ';', '·']) {
    const raw = `Austin, TX (Hybrid ${sep} On-site)`;
    assert.deepEqual(normalizeLocation(raw), {
      location: 'Austin, TX', workMode: 'hybrid', metro: 'Austin, TX',
    }, raw);
  }
  assert.deepEqual(normalizeLocation('Austin, TX (On-site | On-site)'), {
    location: 'Austin, TX', workMode: 'onsite', metro: 'Austin, TX',
  });
});

test('parenthesized mode text the suffix parser does not consume keeps its spelling', () => {
  for (const raw of ['Berlin (vor Ort), Germany', 'Berlin (Hybrid | Vor Ort), Germany']) {
    assert.deepEqual(normalizeLocation(raw), { location: raw, workMode: '', metro: '' }, raw);
  }
});

test('places with a mode word in their name are unchanged', () => {
  assert.equal(normalizeLocation('Hybrid Cloud Lab, Austin, TX').location, 'Hybrid Cloud Lab, Austin, TX');
  assert.deepEqual(normalizeLocation('Remote'), { location: 'Remote', workMode: 'remote', metro: '' });
});

test('an unmatched opening parenthesis does not hide later places or the mode', () => {
  assert.deepEqual(normalizeLocation('Austin, TX (Hybrid; Dallas, TX'), {
    location: 'Austin, TX; Dallas, TX',
    workMode: 'hybrid',
    metro: 'Austin, TX; Dallas, TX',
  });
});
