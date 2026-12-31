// tests/location-normalize-dc-prefix-zip.test.mjs
// Three ways a US posting writes its location that normalizeLocation left as written, although
// each names one place with certainty: the District of Columbia as "D.C.", a leading hybrid or
// on-site marker, and a ZIP code in a part of its own.
//
// Run:  node --test tests/location-normalize-dc-prefix-zip.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeLocation } from '../lib/location-normalize.mjs';

const CANONICAL = {
  'Washington, D.C.': 'Washington, DC',
  'Washington, D.C., United States': 'Washington, DC',
  'Washington, D.C. 20001': 'Washington, DC',
  'Austin, TX, 78701': 'Austin, TX',
  'Austin, Texas, 78701-1234': 'Austin, TX',
  'Hybrid - Austin, TX': 'Austin, TX',
  'On-site: Austin, Texas': 'Austin, TX',
  'In-office \u2013 New York, NY': 'New York, NY',
};

test('D.C., a ZIP part and a leading mode marker read as the canonical place', () => {
  for (const [raw, want] of Object.entries(CANONICAL)) {
    assert.equal(normalizeLocation(raw).location, want, raw);
  }
});

test('a leading hybrid or on-site marker is returned as the work mode', () => {
  assert.equal(normalizeLocation('Hybrid - Austin, TX').workMode, 'hybrid');
  assert.equal(normalizeLocation('On-site: Austin, Texas').workMode, 'onsite');
  assert.equal(normalizeLocation('In-office \u2013 New York, NY').workMode, 'onsite');
});

test('the metro follows once the place is read', () => {
  assert.equal(normalizeLocation('Washington, D.C.').metro, 'Washington, DC');
  assert.equal(normalizeLocation('Hybrid - Round Rock, TX').metro, 'Austin, TX');
  assert.equal(normalizeLocation('Round Rock, TX, 78664').metro, 'Austin, TX');
});

test('results are idempotent', () => {
  for (const raw of Object.keys(CANONICAL)) {
    const once = normalizeLocation(raw);
    const twice = normalizeLocation(once.location);
    assert.equal(twice.location, once.location, raw);
  }
});

test('places that stay uncertain keep their spelling', () => {
  for (const raw of ['Remote - Austin, TX', 'Austin, 78701', 'D.C.', 'Remote Sensing Lab', 'Hybrid Cloud Lab, Austin, TX']) {
    assert.equal(normalizeLocation(raw).location, raw, raw);
  }
  assert.equal(normalizeLocation('Hybrid').location, '');
  // The marker on its own place, as a suffix does today: the place stays, the mode is reported.
  assert.deepEqual(normalizeLocation('Hybrid - Austin'), { location: 'Austin', workMode: 'hybrid', metro: '' });
});

test('a region that is also a country code keeps a postal code part', () => {
  for (const raw of ['Berlin, DE, 10115', 'Pune, IN, 411001']) {
    assert.equal(normalizeLocation(raw).location, raw, raw);
  }
  assert.equal(normalizeLocation('Austin, TX, 78701').location, 'Austin, TX');
});

test('a repeated mode marker is stripped once canonicalized', () => {
  assert.deepEqual(normalizeLocation('Hybrid - Hybrid - Austin, TX'), { location: 'Austin, TX', workMode: 'hybrid', metro: 'Austin, TX' });
  const once = normalizeLocation('Hybrid - Hybrid - Austin, TX');
  assert.equal(normalizeLocation(once.location).location, once.location);
});

test('a marker that repeats to nothing leaves no place', () => {
  assert.deepEqual(normalizeLocation('Hybrid: Hybrid'), { location: '', workMode: 'hybrid', metro: '' });
  assert.equal(normalizeLocation('Hybrid: Austin, TX').location, 'Austin, TX');
});

test('trailing hybrid marker beats a leading on-site marker', () => {
  assert.equal(normalizeLocation('On-site - Austin, TX (Hybrid)').workMode, 'hybrid');
  assert.equal(normalizeLocation('On-site - Austin, TX (Hybrid)').location, 'Austin, TX');
  assert.equal(normalizeLocation('Hybrid - Austin, TX (On-site)').workMode, 'hybrid');
  assert.equal(normalizeLocation('On-site - Austin, TX').workMode, 'onsite');
});

test('a mode-only body after the prefix still selects hybrid', () => {
  assert.equal(normalizeLocation('On-site - Hybrid').workMode, 'hybrid');
  assert.equal(normalizeLocation('On-site - Hybrid').location, '');
  assert.equal(normalizeLocation('On-site - Austin, TX').workMode, 'onsite');
  assert.equal(normalizeLocation('Hybrid - On-site').workMode, 'hybrid');
});

test('repeated mode markers resolve consistently', () => {
  assert.equal(normalizeLocation('On-site - Hybrid - Austin, TX').workMode, 'hybrid');
  assert.equal(normalizeLocation('On-site - Hybrid - Austin, TX').location, 'Austin, TX');
  assert.equal(normalizeLocation('Hybrid - On-site - Austin, TX').workMode, 'hybrid');
});

test('a bare mode word left after a trailing marker is the work mode, not a place', () => {
  const EXPECTED_MODE = {
    'Hybrid, Remote': 'hybrid',
    'Hybrid (Remote)': 'hybrid',
    'On-site, Remote': 'onsite',
    'On-site (Remote)': 'onsite',
    'Hybrid, Hybrid': 'hybrid',
  };
  for (const [raw, wantMode] of Object.entries(EXPECTED_MODE)) {
    const out = normalizeLocation(raw);
    assert.equal(out.location, '', raw);
    assert.equal(out.metro, '', raw);
    assert.equal(out.workMode, wantMode, raw);
  }
  assert.deepEqual(normalizeLocation('Hybrid, Remote'), { location: '', workMode: 'hybrid', metro: '' });
  assert.deepEqual(normalizeLocation('Hybrid (Remote)'), { location: '', workMode: 'hybrid', metro: '' });
  assert.deepEqual(normalizeLocation('On-site, Remote'), { location: '', workMode: 'onsite', metro: '' });
  assert.deepEqual(normalizeLocation('On-site, Hybrid'), { location: '', workMode: 'hybrid', metro: '' });
});
