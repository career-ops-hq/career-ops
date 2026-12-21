// tests/location-filter-city-country-code.test.mjs: "Pune, IN" is India, not Indiana.
//
// A two-letter code after a city is read as a US state when it is a USPS code
// (#6871), and a two-part "City, CC" stays ambiguous (#5159). Several USPS codes
// are also ISO country codes (IN, CA, DE, IL). When the place names a
// well-known city whose own country is that code, the code is the country:
// "Pune, IN", "Toronto, CA", "München, DE, 80802". Read as a state, these
// passed a US home with a Remote allow token, and they passed always_allow:
// [United States] even when block listed the city and the country.
//
// Run:  node --test tests/location-filter-city-country-code.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { homeCountryCodes, namesPlaceOutsideHome, withoutCityCountryCode } from '../providers/_country.mjs';

const FOREIGN = ['Pune, IN', 'Mumbai, IN', 'Bengaluru, IN', 'Toronto, CA', 'Vancouver, CA', 'München, DE, 80802', 'Munich, DE'];
// US places, including towns named like foreign places and codes that are both.
const US = ['Holland, MI', 'Paris, TX', 'Indianapolis, IN', 'Ontario, CA', 'Malta, MT', 'Ottawa, IL', 'Vancouver, WA', 'Munich, ND', 'Dublin, OH', 'Austin, TX, US'];
const REMOTE_TITLE = 'Senior Data Engineer (Remote)';

test('withoutCityCountryCode: only a curated city loses its own country code', () => {
  assert.equal(withoutCityCountryCode('Pune, IN', 'IN'), 'pune');
  assert.equal(withoutCityCountryCode('pune in', 'IN'), 'pune');
  assert.equal(withoutCityCountryCode('Toronto, CA, CA', 'CA'), 'toronto');
  assert.equal(withoutCityCountryCode('München, DE, 80802', 'DE'), 'munchen, 80802');
  for (const place of US) {
    const code = place.split(',')[1].trim();
    assert.equal(withoutCityCountryCode(place, code), place);
  }
  // Here IN follows Indianapolis, so it stays Indiana.
  for (const place of ['Pune or Indianapolis, IN', 'Pune/Indianapolis, IN']) {
    assert.equal(withoutCityCountryCode(place, 'IN'), place);
  }
});

test('a known city and its code do not hide a US state, whatever separates the places', () => {
  const home = homeCountryCodes(['United States']);
  const allow = buildLocationFilter({ allow: ['United States', 'Remote'] });
  const always = buildLocationFilter({ always_allow: ['United States'], block: ['India', 'Pune', 'Canada', 'Toronto'] });
  const locations = ['Pune/Indianapolis, IN', 'Pune or Indianapolis, IN', 'Toronto CA / Ontario, CA'];
  // Jobvite joins places with " · ", Lever with "; ", ADP with " / ".
  for (const separator of [' · ', '; ', ' / ', '/', ' | ', ' or ']) {
    locations.push(`Pune, IN${separator}Indianapolis, IN`, `Toronto, CA${separator}Ontario, CA`);
  }
  for (const location of locations) {
    assert.equal(namesPlaceOutsideHome(location, home), false, location);
    assert.equal(allow(location, undefined, REMOTE_TITLE), true, location);
    assert.equal(always(location, undefined, 'Senior Data Engineer'), true, location);
  }
  // Two foreign cities stay foreign.
  for (const location of ['Pune, IN/Mumbai, IN', 'Pune/Mumbai, IN', 'Toronto, CA / Vancouver, CA']) {
    assert.equal(namesPlaceOutsideHome(location, home), true, location);
    assert.equal(allow(location, undefined, REMOTE_TITLE), false, location);
    assert.equal(always(location, undefined, 'Senior Data Engineer'), false, location);
  }
});

test('namesPlaceOutsideHome: a known foreign city with its own code is outside a US home', () => {
  const home = homeCountryCodes(['United States']);
  for (const place of FOREIGN) assert.equal(namesPlaceOutsideHome(place, home), true, place);
  for (const place of US) assert.equal(namesPlaceOutsideHome(place, home), false, place);
  // The same city is home for its own country.
  assert.equal(namesPlaceOutsideHome('Pune, IN', homeCountryCodes(['India'])), false);
  assert.equal(namesPlaceOutsideHome('Toronto, CA', homeCountryCodes(['Canada'])), false);
});

test('allow [United States, Remote]: a remote title does not admit a foreign city with its code', () => {
  const filter = buildLocationFilter({ allow: ['United States', 'Remote'] });
  for (const place of FOREIGN) assert.equal(filter(place, undefined, REMOTE_TITLE), false, place);
  for (const place of US) assert.equal(filter(place, undefined, REMOTE_TITLE), true, place);
});

test('always_allow [United States]: a state reading no longer overrides block for a foreign city', () => {
  const filter = buildLocationFilter({
    always_allow: ['United States'],
    block: ['India', 'Pune', 'Mumbai', 'Bengaluru', 'Canada', 'Toronto', 'Vancouver', 'Germany', 'Munich', 'München'],
  });
  for (const place of FOREIGN) assert.equal(filter(place, undefined, 'Senior Data Engineer'), false, place);
  // US places named like a blocked city keep their state.
  for (const place of ['Indianapolis, IN', 'Ontario, CA', 'Vancouver, WA', 'Munich, ND']) {
    assert.equal(filter(place, undefined, 'Senior Data Engineer'), true, place);
  }
});
