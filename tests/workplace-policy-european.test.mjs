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

test('partial remote work is hybrid, so it needs the on-site place', () => {
  for (const loc of ['Télétravail partiel - Madrid', 'Teletrabajo parcial - Madrid', 'Teletrabalho parcial - Madrid']) {
    assert.equal(gate(loc).eligible, false, loc);
  }
  assert.equal(gate('Barcelona - Télétravail partiel').reason, 'onsite_location_allowed');
  // Full remote in the same language keeps the remote path.
  assert.equal(gate('Télétravail - Spain').reason, 'remote_region_allowed');
});

test('the French label à distance is a remote label', () => {
  assert.equal(gate('À distance - Spain').reason, 'remote_region_allowed');
  // Ordinary prose about a distance is not a work mode.
  assert.equal(gate('Madrid, Spain - a distance of the office').eligible, false);
});

test('a country keeps the spelling its own language gives it', () => {
  // fold() leaves "ł" alone, so "Włochy" needs its own alias beside "wlochy".
  const us = buildWorkplacePolicy({ onsite_locations: ['Austin'], remote_countries: ['United States'], remote_regions: ['Europe'] });
  for (const loc of ['Remoto - Włochy', 'Remoto - Italia']) {
    assert.equal(us(loc).eligible, false, loc);
    assert.equal(us(loc).reason, 'remote_country_restricted', loc);
  }
});

test('the hyphenated French country names are countries too', () => {
  const nl = buildWorkplacePolicy({ onsite_locations: ['Amsterdam'], remote_countries: ['Netherlands'], remote_regions: ['Europe'] });
  assert.equal(nl('Remote - Pays-Bas').reason, 'remote_region_allowed');
  assert.equal(nl('Remote - Pays Bas').reason, 'remote_region_allowed');
  const gb = buildWorkplacePolicy({ onsite_locations: ['London'], remote_countries: ['United Kingdom'], remote_regions: ['Europe'] });
  assert.equal(gb('Remote - Royaume-Uni').reason, 'remote_region_allowed');
  assert.equal(gb('Remote - Royaume Uni').reason, 'remote_region_allowed');
});

test('a work-mode phrase is not read as a country code', () => {
  // "på distans" folds to "pa distans", and "pa" is Panama's ISO code.
  assert.equal(gate('På distans - Spain').reason, 'remote_region_allowed');
  assert.equal(gate('På distans, Spanien').reason, 'remote_region_allowed');
  assert.equal(gate('Distansarbete - Spain').reason, 'remote_region_allowed');
});

test('"lingua franca" in a description names no country', () => {
  const offer = { description: 'English is the only lingua franca used within the team.' };
  assert.equal(gate('Remote - Worldwide', '', offer).reason, 'remote_region_allowed');
  // The alias still resolves a country label of its own.
  assert.equal(gate('Remote - Franca').eligible, false);
});

test('the country guard reads the spellings the keyword matcher reads', () => {
  const us = buildWorkplacePolicy({ onsite_locations: ['Austin'], remote_countries: ['United States'], remote_regions: ['Europe'] });
  for (const loc of ['Homeoffice - Vereinigtes Königreich', 'Homeoffice - Royaume-Uni', 'Homeoffice - Ausztria', 'Homeoffice - Norwegia']) {
    assert.equal(us(loc).eligible, false, loc);
    assert.equal(us(loc).reason, 'remote_country_restricted', loc);
  }
  assert.equal(us('Homeoffice - United States').reason, 'remote_region_allowed');
});

test('Portuguese negators keep a remote label from counting', () => {
  for (const loc of ['Madrid, Spain - não remoto', 'Madrid, Spain, sem teletrabalho']) {
    assert.equal(gate(loc).eligible, false, loc);
  }
  assert.equal(gate('Teletrabalho - Spain').reason, 'remote_region_allowed');
});
