// tests/location-filter-iso3-country.test.mjs: "Ottawa, ON, CAN" is in Canada.
//
// ADP and some Workday boards end a place with a three-letter ISO country code.
// location_filter names countries, so allow: [Canada] dropped these postings,
// block: [Canada] let them through, and a US home with a Remote allow token
// admitted them under a remote title.
//
// Run:  node --test tests/location-filter-iso3-country.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { withCountryNames } from '../providers/_country.mjs';

const PLACES = [
  ['Ottawa, ON, CAN', 'Canada'],
  ['Quezon City, PHL', 'Philippines'],
  ['Monterrey, Nuevo León, MEX', 'Mexico'],
  ['Stevenage, herts, GBR', 'United Kingdom'],
  ['Bengaluru, IND', 'India'],
  ['Barcelona, ESP', 'Spain'],
];

test('withCountryNames: only an uppercase assigned code that ends a place', () => {
  assert.equal(withCountryNames('Ottawa, ON, CAN'), 'Ottawa, ON, Canada');
  assert.equal(withCountryNames('Monterrey, MEX / Pune, IND'), 'Monterrey, Mexico / Pune, India');
  assert.equal(withCountryNames('Toronto, ON, CAN · Vancouver, BC, CAN'), 'Toronto, ON, Canada · Vancouver, BC, Canada');
  for (const same of ['Atlanta, GA, USA', 'Tbilisi, GEO', 'New York, NYC', 'Toronto, can', 'CAN Bank, Austin, TX', 'Remote, CAN or USA', 'Dublin, OH', '']) {
    assert.equal(withCountryNames(same), same);
  }
});

test('allow and block by country name read the three-letter code', () => {
  for (const [place, country] of PLACES) {
    assert.equal(buildLocationFilter({ allow: [country] })(place, undefined, 'Engineer'), true, `allow ${place}`);
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), false, `block ${place}`);
    assert.equal(buildLocationFilter({ allow: ['Remote'], always_allow: [country] })(place, undefined, 'Engineer'), true, `always_allow ${place}`);
  }
});

test('a remote title does not admit a place in another country written as a code', () => {
  const us = buildLocationFilter({ allow: ['United States', 'Remote'] });
  for (const [place] of PLACES) assert.equal(us(place, undefined, 'Engineer (Remote)'), false, place);
  for (const place of ['Atlanta, GA, USA', 'Austin, USA', 'Ottawa, ON, CAN / Austin, TX, USA']) {
    assert.equal(us(place, undefined, 'Engineer (Remote)'), true, place);
  }
});

test('a list that already names the code keeps matching it', () => {
  assert.equal(buildLocationFilter({ allow: ['CAN'] })('Ottawa, ON, CAN', undefined, 'Engineer'), true);
  assert.equal(buildLocationFilter({ block: ['PHL'] })('Quezon City, PHL', undefined, 'Engineer'), false);
  assert.equal(buildLocationFilter({ allow: ['exact:Ottawa, ON, CAN'] })('Ottawa, ON, CAN', undefined, 'Engineer'), true);
});
