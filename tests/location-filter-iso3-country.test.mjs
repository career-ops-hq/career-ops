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
import { trailingCountryCodes } from '../providers/_country.mjs';

const PLACES = [
  ['Ottawa, ON, CAN', 'Canada'],
  ['Quezon City, PHL', 'Philippines'],
  ['Monterrey, Nuevo León, MEX', 'Mexico'],
  ['Stevenage, herts, GBR', 'United Kingdom'],
  ['Bengaluru, IND', 'India'],
  ['Barcelona, ESP', 'Spain'],
  ['Ankara, TUR', 'Turkey'],
  ['Bremen, DEU', 'Deutschland'],
  ['Remote (Quezon City, PHL)', 'Philippines'],
];

test('trailingCountryCodes: only an uppercase assigned code that ends a place', () => {
  assert.deepEqual(trailingCountryCodes('Ottawa, ON, CAN'), ['CA']);
  assert.deepEqual(trailingCountryCodes('Monterrey, MEX / Pune, IND'), ['MX', 'IN']);
  assert.deepEqual(trailingCountryCodes('Toronto, ON, CAN · Madrid, ESP (Hybrid)'), ['CA', 'ES']);
  assert.deepEqual(trailingCountryCodes('Remote (Quezon City, PHL)'), ['PH']);
  for (const none of ['Atlanta, GA, USA', 'Tbilisi, GEO', 'New York, NYC', 'Toronto, can', 'CAN Bank, Austin, TX', 'Remote, CAN or USA', 'Dublin, OH', '', null]) {
    assert.deepEqual(trailingCountryCodes(none), [], String(none));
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

test('the code stands for one country, not for every word in its name', () => {
  const hongKong = buildLocationFilter({ always_allow: ['Hong Kong'], block_hard: ['China'] });
  assert.equal(hongKong('Central, HKG', undefined, 'Engineer'), true);
  assert.equal(hongKong('Shenzhen, CHN', undefined, 'Engineer'), false);
  // "Papua New Guinea", "South Sudan", "Macao SAR China", "Caribbean Netherlands",
  // and the other way round "Guinea" is not "Equatorial Guinea".
  for (const [place, other] of [['Port Moresby, PNG', 'Guinea'], ['Juba, SSD', 'Sudan'], ['Taipa, MAC', 'China'], ['Kralendijk, BES', 'Netherlands'], ['Conakry, GIN', 'Equatorial Guinea']]) {
    assert.equal(buildLocationFilter({ block: [other] })(place, undefined, 'Engineer'), true, place);
  }
  // Hong Kong is not home for a list that names China.
  assert.equal(buildLocationFilter({ allow: ['China', 'Remote'] })('Central, HKG', undefined, 'Engineer (Remote)'), false);
});

test('a list that already names the code keeps matching it', () => {
  assert.equal(buildLocationFilter({ allow: ['CAN'] })('Ottawa, ON, CAN', undefined, 'Engineer'), true);
  assert.equal(buildLocationFilter({ block: ['PHL'] })('Quezon City, PHL', undefined, 'Engineer'), false);
  assert.equal(buildLocationFilter({ allow: ['exact:Ottawa, ON, CAN'] })('Ottawa, ON, CAN', undefined, 'Engineer'), true);
});

test('a trailing USA matches a list that names the United States', () => {
  const allow = buildLocationFilter({ allow: ['United States'] });
  const block = buildLocationFilter({ block: ['United States'] });
  for (const place of ['St Louis, MO, USA', 'Milford, CT 06460, USA', 'Austin, TX, USA; Remote']) {
    assert.equal(allow(place), true, `allow ${place}`);
    assert.equal(block(place), false, `block ${place}`);
  }
  assert.equal(allow('Usa, Oita, JP'), false);
});

test('USA names the United States alone, after a state code and before a ZIP', () => {
  const allow = buildLocationFilter({ allow: ['United States'] });
  const block = buildLocationFilter({ block: ['United States'] });
  for (const place of [
    'Washington, DC, USA, 20008',
    'Fort Worth, TX, USA 76102',
    'Fort Worth, TX, USA 76102-1234',
    'Fort Worth, TX, USA,76102',
    'Fort Worth, TX 76102 USA',
    'Cambridge, MA USA',
    'USA',
    'USA (Phoenix)',
    'USA - Phoenix',
    'London, UK; USA',
    'Canada / USA',
  ]) {
    assert.equal(allow(place), true, `allow ${place}`);
    assert.equal(block(place), false, `block ${place}`);
  }
  for (const place of ['USA (Oita, JP)', 'Usa', 'USA Street, Paris, FR', 'Perth, WA, AUSA', 'USA 1234567, Oita, JP', 'USA12345', 'USA12345-6789']) {
    assert.equal(allow(place), false, `allow ${place}`);
    assert.equal(block(place), true, `block ${place}`);
  }
});

test('a foreign address in parentheses outranks a trailing USA', () => {
  const allow = buildLocationFilter({ allow: ['United States'] });
  const block = buildLocationFilter({ block: ['United States'] });
  assert.equal(allow('Remote, USA (Oita, JP)'), false);
  assert.equal(block('Remote, USA (Oita, JP)'), true);
  assert.equal(allow('Austin, TX, USA (Hybrid)'), true);
  assert.equal(block('Austin, TX, USA (Hybrid)'), false);
});
