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
    'Austin, TX OR New York, NY': 'Austin, TX; New York, NY',
    'Salem, OR / Austin, TX': 'Salem, OR; Austin, TX',
    'Austin, TX, 78701 / New York, NY 10001': 'Austin, TX; New York, NY',
    "St. John's, Newfoundland and Labrador, Canada / Paris, France": "St. John's, Canada; Paris, France",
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

test('places are left as written when the country of one is not known', () => {
  const text = 'Port of Spain, Trinidad and Tobago / Paris, France';
  assert.equal(normalizeLocation(text).location, text);
});

test('a work mode on one of the places is read and removed', () => {
  const want = { location: 'Paris, France; Round Rock, TX', workMode: 'hybrid', metro: 'Austin, TX' };
  assert.deepEqual(normalizeLocation('Paris, France / Hybrid - Round Rock, TX'), want);
  assert.deepEqual(normalizeLocation('Paris, France (Hybrid) / Round Rock, TX'), want);
  assert.deepEqual(normalizeLocation('Paris, France / Round Rock, TX - Remote (Hybrid)'), want);
});

test('a list that starts with Remote gives no metro', () => {
  const text = 'Remote - Georgetown, TX or Round Rock, TX';
  assert.deepEqual(normalizeLocation(text), { location: text, workMode: 'remote', metro: '' });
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
