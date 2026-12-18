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
import { codeIsCityCountry, homeCountryCodes, namesPlaceOutsideHome } from '../providers/_country.mjs';

const FOREIGN = ['Pune, IN', 'Mumbai, IN', 'Bengaluru, IN', 'Toronto, CA', 'Vancouver, CA', 'München, DE, 80802', 'Munich, DE'];
// US places, including towns named like foreign places and codes that are both.
const US = ['Holland, MI', 'Paris, TX', 'Indianapolis, IN', 'Ontario, CA', 'Malta, MT', 'Ottawa, IL', 'Vancouver, WA', 'Munich, ND', 'Dublin, OH', 'Austin, TX, US'];
const REMOTE_TITLE = 'Senior Data Engineer (Remote)';

test('codeIsCityCountry: only a curated city and its own country code', () => {
  for (const place of ['Pune, IN', 'Toronto, CA', 'München, DE, 80802']) {
    const code = place.split(',')[1].trim();
    assert.equal(codeIsCityCountry(place, code), true, place);
  }
  assert.equal(codeIsCityCountry('Holland, MI', 'MI'), false);
  assert.equal(codeIsCityCountry('Indianapolis, IN', 'IN'), false);
  assert.equal(codeIsCityCountry('Ontario, CA', 'CA'), false);
  assert.equal(codeIsCityCountry('Malta, MT', 'MT'), false);
  assert.equal(codeIsCityCountry('Ottawa, IL', 'IL'), false);
});

test('codeIsCityCountry: the city counts only right before its code', () => {
  assert.equal(codeIsCityCountry('pune in', 'IN'), true);
  // Here IN follows Indianapolis, so it stays Indiana.
  assert.equal(codeIsCityCountry('Pune or Indianapolis, IN', 'IN'), false);
  assert.equal(namesPlaceOutsideHome('Pune or Indianapolis, IN', homeCountryCodes(['United States'])), false);
  const filter = buildLocationFilter({ always_allow: ['United States'], block: ['India', 'Pune'] });
  assert.equal(filter('Pune or Indianapolis, IN', undefined, 'Senior Data Engineer'), true);
});

test('each place is checked on its own: a known city does not hide the next place\'s state', () => {
  const home = homeCountryCodes(['United States']);
  const filter = buildLocationFilter({ allow: ['United States', 'Remote'] });
  // Jobvite joins places with " · ", Lever with "; ".
  for (const location of ['Toronto, CA · Ontario, CA', 'Toronto, CA; Ontario, CA']) {
    assert.equal(namesPlaceOutsideHome(location, home), false, location);
    assert.equal(filter(location, undefined, REMOTE_TITLE), true, location);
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
