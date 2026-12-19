// tests/location-filter-foreign-region.test.mjs: "Perth, WA, Australia" is not in Washington.
//
// A two-letter region before another country's name is that country's region. Read
// as a US state, it passed a US home with a Remote allow token, and it passed
// always_allow: [United States] even when block listed the country.
//
// Run:  node --test tests/location-filter-foreign-region.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { homeCountryCodes, namesPlaceOutsideHome, withoutForeignRegionCode } from '../providers/_country.mjs';

const FOREIGN = ['Perth, WA, Australia', 'MILANO, MI, ITA', 'Milano, MI, Italy', 'Chennai, TN, India', 'Midleton Co, CO, IRL', 'Perth, WA 6000, Australia', 'Sydney, NSW, Australia, Perth, WA, Australia', 'Remote (Milano, MI, Italy)'];
const US = ['Austin, TX, USA', 'Austin, TX, United States', 'Detroit, MI', 'Atlanta, GA, Georgia', 'Perth, WA, Australia; Seattle, WA', 'Milano, MI, Italy / Detroit, MI, USA'];

test('withoutForeignRegionCode: only a region that another country follows', () => {
  assert.equal(withoutForeignRegionCode('Perth, WA, Australia'), 'Perth, Australia');
  assert.equal(withoutForeignRegionCode('Perth, WA 6000, Australia'), 'Perth, Australia');
  assert.equal(withoutForeignRegionCode('Chennai, TN 600001, India'), 'Chennai, India');
  assert.equal(withoutForeignRegionCode('milano, mi, ita / Detroit, MI, USA'), 'milano, ita / Detroit, MI, USA');
  for (const same of ['Austin, TX, USA', 'Detroit, MI', 'Atlanta, GA, Georgia', 'San Juan, PR, Puerto Rico', 'Remote, CA, Canada or US', 'Paris, TX, Francis', 'Austin, TX 78701, USA', 'Remote, US, Canada', 'Remote, UK, Germany', 'Boston, MA, Germany', 'Austin, TX, Italy']) {
    assert.equal(withoutForeignRegionCode(same), same);
  }
});

test('a US home with Remote does not admit a foreign region that looks like a state', () => {
  const home = homeCountryCodes(['United States']);
  const filter = buildLocationFilter({ allow: ['United States', 'Remote'] });
  for (const place of FOREIGN) {
    assert.equal(namesPlaceOutsideHome(place, home), true, place);
    assert.equal(filter(place, undefined, 'Engineer (Remote)'), false, place);
  }
  for (const place of US) assert.equal(filter(place, undefined, 'Engineer (Remote)'), true, place);
});

test('a country list and a city of two countries read as before', () => {
  const us = buildLocationFilter({ allow: ['United States', 'Remote'] });
  for (const place of ['Remote, US, Canada', 'Austin, US, Canada', 'Boston, MA, Germany']) {
    assert.equal(us(place, undefined, 'Engineer (Remote)'), true, place);
  }
  const uk = buildLocationFilter({ allow: ['United Kingdom', 'Remote'] });
  assert.equal(uk('Remote, UK, Germany', undefined, 'Engineer (Remote)'), true);
  // "Victoria" is also in Canada, but the place names Australia.
  const canada = buildLocationFilter({ allow: ['Canada', 'Remote'] });
  for (const place of ['Remote (Victoria Park, WA, Australia)', 'Victoria (Hybrid), WA, Australia', 'Remote (Perth, WA, aus)']) {
    assert.equal(canada(place, undefined, 'Engineer (Remote)'), false, place);
  }
  const australia = buildLocationFilter({ allow: ['Australia', 'Remote'] });
  for (const place of ['Remote (Perth, WA, aus)', 'Remote (Perth, WA, Australia)']) {
    assert.equal(australia(place, undefined, 'Engineer (Remote)'), true, place);
  }
  // Another place in the same text keeps its city.
  for (const place of ['Remote (Victoria, BC) · Cagliari, CA, Italy', 'Victoria, Cagliari, CA, Italy']) {
    assert.equal(canada(place, undefined, 'Engineer (Remote)'), true, place);
  }
});

test('"/" and "|" separate places for the US state check', () => {
  const filter = buildLocationFilter({ always_allow: ['United States', 'USA'], allow: ['United States', 'USA'] });
  for (const place of ['San Francisco, CA | Seattle, WA', 'Sunnyvale, CA / Bellevue, WA', 'Sunnyvale, CA/Bellevue, WA', 'Austin TX / Perth, WA, Australia', 'Perth, WA, Australia | Austin TX', 'CA/NY/TX']) {
    assert.equal(filter(place, undefined, 'Engineer'), true, place);
  }
  for (const place of ['DE/FR', 'DE / FR', 'Remote (DE/FR)', 'Germany (DE) / France (FR)', 'Perth, WA, Australia / Milano, MI, Italy', 'Toronto, ON, CA | Paris, France']) {
    assert.equal(filter(place, undefined, 'Engineer'), false, place);
  }
});

test('always_allow [United States] does not beat block for a foreign region', () => {
  const filter = buildLocationFilter({ always_allow: ['United States'], block: ['Australia', 'Italy', 'India', 'Ireland'] });
  for (const place of FOREIGN) assert.equal(filter(place, undefined, 'Engineer'), false, place);
  for (const place of [...US, 'San Juan, PR, Puerto Rico', 'Austin TX; Perth, WA, Australia']) {
    assert.equal(filter(place, undefined, 'Engineer'), true, place);
  }
});
