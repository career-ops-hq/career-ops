// Two places written with "/", "or", "and" or "&" are two places. Read as one
// "City, Region, Country", "Paris, France / Berlin, Germany" became "Paris, Germany".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocation } from '../lib/location-normalize.mjs';

test('places that each name their state or country are split', () => {
  const cases = {
    'Paris, France / Berlin, Germany': 'Paris, France; Berlin, Germany',
    'Paris, France/Berlin, Germany': 'Paris, France; Berlin, Germany',
    'London, UK or Dublin, Ireland': 'London, United Kingdom; Dublin, Ireland',
    'London, UK and Dublin, Ireland': 'London, United Kingdom; Dublin, Ireland',
    'London, UK & Dublin, Ireland': 'London, United Kingdom; Dublin, Ireland',
    'San Francisco, CA / London, UK': 'San Francisco, CA; London, United Kingdom',
    'Toronto, Canada / Austin, TX, USA': 'Toronto, Canada; Austin, TX',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(normalizeLocation(raw).location, want, raw);
});

test('the work mode and every metro are kept', () => {
  assert.deepEqual(normalizeLocation('London, UK / Paris, France (Hybrid)'), {
    location: 'London, United Kingdom; Paris, France', workMode: 'hybrid', metro: '',
  });
  assert.deepEqual(normalizeLocation('Austin, TX or New York, NY'), {
    location: 'Austin, TX; New York, NY', workMode: '', metro: 'Austin, TX; New York, NY',
  });
});

test('one place with a joining word in its name stays one place', () => {
  const cases = {
    "St. John's, Newfoundland and Labrador, Canada": "St. John's, Canada",
    'Brighton, Brighton and Hove, United Kingdom': 'Brighton, United Kingdom',
    'Port of Spain, Trinidad and Tobago': 'Port of Spain, Trinidad and Tobago',
    'Frankfurt / Main, Germany': 'Frankfurt / Main, Germany',
    'Austin or Remote': 'Austin or Remote',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(normalizeLocation(raw).location, want, raw);
});
