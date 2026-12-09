// buildWorkplacePolicy reads the remote, hybrid and on-site words that German,
// Spanish, French, Italian, Portuguese, Dutch, Swedish and Polish boards print.
// Phrasings are written for this test, not taken from postings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkplacePolicy } from '../providers/_country.mjs';

const gate = buildWorkplacePolicy({
  onsite_locations: ['Barcelona'],
  remote_countries: ['Spain', 'ES'],
  remote_regions: ['Europe', 'EU', 'Worldwide'],
});

test('a remote label in the local language with an eligible country is admitted', () => {
  for (const loc of ['Teletrabajo, España', 'Remoto - Spain', 'Remoto (España)', 'Homeoffice - Europe', 'Télétravail - Europe', 'Home Office, Spain', 'Telearbeit - Worldwide']) {
    assert.equal(gate(loc).eligible, true, loc);
    assert.equal(gate(loc).reason, 'remote_region_allowed', loc);
  }
});

test('a remote label in the local language still needs an eligible country', () => {
  for (const loc of ['Teletrabajo, Mexico', 'Remoto - Brazil', 'Homeoffice, Australia', 'Thuiswerk - United States']) {
    assert.equal(gate(loc).eligible, false, loc);
  }
});

test('a hybrid or on-site label outside the on-site locations is kept out', () => {
  for (const loc of ['Híbrido, Madrid', 'Presencial - Madrid', 'Vor Ort - Madrid', 'Hybride, Spain', 'In sede - Spain']) {
    assert.equal(gate(loc).eligible, false, loc);
  }
});

test('a hybrid label in the on-site city is an on-site place, not remote', () => {
  assert.equal(gate('Barcelona (Híbrido)').reason, 'onsite_location_allowed');
  assert.equal(gate('Barcelona - Presencial').reason, 'onsite_location_allowed');
  assert.equal(gate('Barcelona - Spain, Hybride').reason, 'onsite_location_allowed');
});

test('a negated remote label is not remote', () => {
  for (const loc of ['Madrid, Spain (nicht remote)', 'Madrid, Spain - sin teletrabajo', 'Madrid, Spain, senza remoto']) {
    assert.equal(gate(loc).eligible, false, loc);
  }
});

test('a remote label in the title reads when the board gives no workplace type', () => {
  assert.equal(gate('Spain', 'Entwickler (Homeoffice)').reason, 'remote_region_allowed');
  assert.equal(gate('Spain', 'Desarrollador - Teletrabajo').reason, 'remote_region_allowed');
  assert.equal(gate('Spain', 'Developer').eligible, false);
});

test('English labels keep their result', () => {
  assert.equal(gate('Remote, Spain').eligible, true);
  assert.equal(gate('Remote - Australia').eligible, false);
  assert.equal(gate('Barcelona (Hybrid)').reason, 'onsite_location_allowed');
  assert.equal(gate('Madrid, Spain (not remote)').eligible, false);
});
