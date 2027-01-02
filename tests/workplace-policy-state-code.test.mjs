import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkplacePolicy } from '../providers/_country.mjs';

// Two-letter USPS codes that Intl also resolves as ISO countries.
// IN and ME are in the prose-word skip too. The state shape still has to win.
const COLLIDING_STATE_CODES = [
  ['AL', 'Albania'],
  ['AZ', 'Azerbaijan'],
  ['AR', 'Argentina'],
  ['CA', 'Canada'],
  ['CO', 'Colombia'],
  ['DE', 'Germany'],
  ['GA', 'Gabon'],
  ['ID', 'Indonesia'],
  ['IL', 'Israel'],
  ['IN', 'India'],
  ['KY', 'Cayman Islands'],
  ['LA', 'Laos'],
  ['MA', 'Morocco'],
  ['MD', 'Moldova'],
  ['ME', 'Montenegro'],
  ['MN', 'Mongolia'],
  ['MO', 'Macao SAR China'],
  ['MS', 'Montserrat'],
  ['MT', 'Malta'],
  ['NC', 'New Caledonia'],
  ['NE', 'Niger'],
  ['NH', 'Vanuatu'],
  ['PA', 'Panama'],
  ['SC', 'Seychelles'],
  ['SD', 'Sudan'],
  ['TN', 'Tunisia'],
  ['VA', 'Vatican City'],
];

const us = buildWorkplacePolicy({
  onsite_locations: ['Office City', 'River Bend', 'Cedar Grove', 'LA', 'Berlin', 'Toronto', 'Bengaluru'],
  onsite_countries: ['United States'],
  remote_countries: ['United States'],
});

test('South Carolina abbreviations are a US state, not Seychelles', () => {
  for (const location of [
    'Office City, SC',
    'Office City SC',
    'River Bend, SC',
    'Cedar Grove, SC',
    'Hybrid - Office City, SC',
  ]) {
    assert.deepEqual(us(location), { eligible: true, reason: 'onsite_location_allowed' }, location);
  }
  assert.deepEqual(us('Office City, WV'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Office City, South Carolina'), { eligible: true, reason: 'onsite_location_allowed' });
});

test('a state code in City, ST beats the ISO country with the same letters', () => {
  for (const [code, country] of COLLIDING_STATE_CODES) {
    const location = `Office City, ${code}`;
    assert.deepEqual(us(location), { eligible: true, reason: 'onsite_location_allowed' }, `${location} is not ${country}`);
  }
  assert.deepEqual(us('LA, CA'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Office City CA'), { eligible: true, reason: 'onsite_location_allowed' });
});

test('SC, US is the United States, not Seychelles', () => {
  const seychelles = buildWorkplacePolicy({
    onsite_locations: ['Office City', 'Victoria'],
    onsite_countries: ['Seychelles'],
    remote_countries: ['Seychelles'],
    remote_regions: ['Worldwide'],
  });
  assert.equal(seychelles('Remote, SC, US').reason, 'remote_country_restricted');
  assert.equal(seychelles('Office City, SC, US').reason, 'onsite_country_restricted');
  assert.equal(us('Remote, SC, US').eligible, true);
  assert.deepEqual(us('Office City, SC, US'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Office City, SC, USA'), { eligible: true, reason: 'onsite_location_allowed' });
});

test('country slots, hyphen codes, names, and a bare code stay countries', () => {
  const germany = buildWorkplacePolicy({
    onsite_locations: ['Berlin', 'Bremen'],
    onsite_countries: ['Germany'],
    remote_countries: ['Germany'],
    remote_regions: ['Europe'],
  });
  assert.equal(germany('Berlin, BE, DE').eligible, true);
  assert.equal(germany('Bremen, DE').eligible, true);
  assert.equal(germany('Berlin, Germany').eligible, true);
  assert.equal(germany('Remote, DE').eligible, true);
  assert.equal(germany('Remote - DE').eligible, true);
  assert.equal(germany('Remote Europe - DE').eligible, true);
  assert.equal(us('Berlin, BE, DE').reason, 'onsite_country_restricted');
  assert.equal(us('Remote, DE').reason, 'remote_country_restricted');
  assert.equal(us('Remote - DE').reason, 'remote_country_restricted');

  const spain = buildWorkplacePolicy({
    onsite_locations: ['Barcelona'],
    remote_countries: ['Spain'],
    remote_regions: ['Europe'],
  });
  assert.equal(spain('Remote Europe - DE').eligible, false);
  assert.equal(spain('Remote Europe - DE | Wilmington, DE').reason, 'remote_country_restricted');
  assert.equal(spain('Remote Europe - DE; Wilmington, DE').reason, 'remote_country_restricted');
  assert.deepEqual(us('Office City, SC | Wilmington, DE'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.equal(spain('Remote (ES)').eligible, true);

  const canada = buildWorkplacePolicy({
    onsite_locations: ['Toronto', 'Perth'],
    onsite_countries: ['Canada'],
    remote_countries: ['Canada'],
  });
  assert.equal(canada('Toronto, ON, CA').eligible, true);
  assert.equal(us('Toronto, ON, CA').reason, 'onsite_country_restricted');
  assert.equal(canada('Perth WA, AU').reason, 'onsite_country_restricted');

  const india = buildWorkplacePolicy({
    onsite_locations: ['Bengaluru', 'Pune'],
    onsite_countries: ['India'],
    remote_countries: ['India'],
  });
  assert.equal(india('Bengaluru, KA, IN').eligible, true);
  assert.equal(india('Bengaluru, Karnataka, IN').eligible, true);
  assert.equal(india('Pune, IN').eligible, true);

  const australia = buildWorkplacePolicy({
    onsite_locations: ['Perth'],
    onsite_countries: ['Australia'],
    remote_countries: ['Australia'],
  });
  assert.equal(australia('Perth WA, AU').eligible, true);

  const seychelles = buildWorkplacePolicy({
    onsite_locations: ['Victoria'],
    onsite_countries: ['Seychelles'],
    remote_countries: ['Seychelles'],
    remote_regions: ['Worldwide'],
  });
  assert.equal(seychelles('Victoria, Seychelles').eligible, true);
  assert.equal(seychelles('Remote - SC').eligible, true);
  assert.equal(us('SC').reason, 'onsite_outside_allowed_locations');
  assert.equal(us('Remote - SC').reason, 'remote_country_restricted');
});

test('a trailing Hybrid tag does not turn a state code into a country', () => {
  assert.deepEqual(us('Office City, SC (Hybrid)'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Berlin, DE (Hybrid)'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Office City, SC (Hybrid) | River Bend, SC'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Office City, SC (Hybrid) · River Bend, SC'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(us('Office City, SC (Hybrid) | Berlin, Germany'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.equal(us('Berlin, Germany (Hybrid)').reason, 'onsite_country_restricted');
});

test('a state code is US evidence unless the policy country uses those letters', () => {
  const france = buildWorkplacePolicy({
    onsite_locations: ['Paris'],
    onsite_countries: ['France'],
    remote_countries: ['France'],
  });
  assert.equal(france('Paris, ID').reason, 'onsite_country_restricted');
  assert.equal(france('Paris, ID (Hybrid)').reason, 'onsite_country_restricted');
  assert.deepEqual(us('Office City, ID'), { eligible: true, reason: 'onsite_location_allowed' });

  const germany = buildWorkplacePolicy({
    onsite_locations: ['Berlin', 'Bremen'],
    onsite_countries: ['Germany'],
    remote_countries: ['Germany'],
    remote_regions: ['Europe'],
  });
  assert.equal(germany('Bremen, DE').eligible, true);
  assert.equal(germany('Bremen, DE (Hybrid)').eligible, true);
  assert.equal(germany('Berlin, TX').reason, 'onsite_country_restricted');
  assert.deepEqual(germany('Berlin, Germany | Austin, TX'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.equal(germany('Berlin, TX | Munich, Germany').reason, 'onsite_country_restricted');
  assert.equal(germany('Remote, Germany | Austin, TX').reason, 'remote_region_allowed');
  assert.equal(germany('Remote | Bremen, DE').reason, 'remote_region_allowed');
  assert.equal(germany('Remote | Bremen, DE | Austin, TX').reason, 'remote_region_allowed');
  const presence = 'Remote work in Europe where we have a hiring presence.';
  assert.equal(germany('Remote | Bremen, DE', '', { description: presence }).reason, 'remote_region_allowed');
  const spain = buildWorkplacePolicy({
    onsite_locations: ['Barcelona'],
    remote_countries: ['Spain'],
    remote_regions: ['Europe'],
  });
  assert.equal(spain('Remote | Bremen, DE').reason, 'remote_country_restricted');
  assert.equal(spain('Remote | Bremen, DE | Austin, TX').reason, 'remote_country_restricted');
  assert.equal(spain('Remote | Bremen, DE', '', { description: presence }).reason, 'remote_country_restricted');

  const usRemote = buildWorkplacePolicy({
    onsite_locations: ['Office City'],
    onsite_countries: ['United States'],
    remote_countries: ['United States'],
    remote_regions: ['North America'],
  });
  const northAmerica = 'Remote work in North America where we have a hiring presence.';
  assert.equal(usRemote('Remote | Office City, SC', '', { description: northAmerica }).reason, 'remote_region_allowed');
  assert.equal(usRemote('Remote | St Louis, MO').reason, 'remote_region_allowed');
  assert.equal(usRemote('Remote | Berlin, Germany', '', { description: northAmerica }).reason, 'remote_country_restricted');
  assert.equal(usRemote('Remote | Austin, TX | Berlin, Germany').reason, 'remote_region_allowed');
  assert.equal(usRemote('Remote | Berlin, Germany').reason, 'remote_country_restricted');
  assert.equal(germany('Remote | Bremen, DE | Paris, France').reason, 'remote_region_allowed');
  assert.equal(us('Remote Europe, DE').reason, 'remote_country_restricted');
  assert.equal(germany('Remote Europe, DE').eligible, true);
  assert.equal(spain('Remote Europe, DE').reason, 'remote_country_restricted');
  assert.equal(us('Remote Germany, DE').reason, 'remote_country_restricted');
  assert.equal(germany('Remote Germany, DE').eligible, true);
});

test('a spaced slash or dash separates places, so each City, ST keeps its state', () => {
  for (const [code, country] of COLLIDING_STATE_CODES) {
    for (const location of [
      `River Bend, ${code} / Office City, SC`,
      `River Bend, ${code} - Office City, SC`,
      `River Bend, ${code} – Office City, SC`,
      `River Bend, ${code} — Office City, SC`,
    ]) {
      assert.deepEqual(us(location), { eligible: true, reason: 'onsite_location_allowed' }, `${location}: ${code} is not ${country}`);
    }
    assert.equal(us(`Remote - River Bend, ${code} - Cedar Grove, TX`).reason, 'remote_region_allowed', `${code} is not ${country}`);
    assert.equal(us(`Remote / River Bend, ${code} / Cedar Grove, TX`).reason, 'remote_region_allowed', `${code} is not ${country}`);
  }
});

test('separating places on a spaced slash or dash still sees real countries', () => {
  assert.equal(us('Remote - Toronto, Canada').reason, 'remote_country_restricted');
  assert.equal(us('Remote / Berlin, Germany').reason, 'remote_country_restricted');
  assert.equal(us('Remote - DE').reason, 'remote_country_restricted');
  assert.equal(us('Toronto, ON, CA / Berlin, BE, DE').reason, 'onsite_country_restricted');
  assert.deepEqual(us('Toronto, ON, CA / Office City, SC'), { eligible: true, reason: 'onsite_location_allowed' });

  const canada = buildWorkplacePolicy({
    onsite_locations: ['Toronto'],
    onsite_countries: ['Canada'],
    remote_countries: ['Canada'],
  });
  assert.equal(canada('Toronto, ON, CA / Office City, SC').eligible, true);
  assert.equal(canada('Office City, CA / River Bend, SC').reason, 'onsite_outside_allowed_locations');

  const germany = buildWorkplacePolicy({
    onsite_locations: ['Berlin', 'Bremen'],
    onsite_countries: ['Germany'],
    remote_countries: ['Germany'],
    remote_regions: ['Europe'],
  });
  assert.equal(germany('Berlin, TX / Munich, Germany').reason, 'onsite_country_restricted');
  assert.equal(germany('Berlin, TX - Munich, Germany').reason, 'onsite_country_restricted');
  assert.deepEqual(germany('Berlin, Germany / Austin, TX'), { eligible: true, reason: 'onsite_location_allowed' });

  const spain = buildWorkplacePolicy({
    onsite_locations: ['Barcelona'],
    remote_countries: ['Spain'],
    remote_regions: ['Europe'],
  });
  assert.equal(spain('Remote Europe - DE / Wilmington, DE').reason, 'remote_country_restricted');
});

test('an unspaced slash or dash stays inside one place', () => {
  const hyphenated = buildWorkplacePolicy({
    onsite_locations: ['Winston-Salem', 'Dallas/Fort Worth'],
    onsite_countries: ['United States'],
    remote_countries: ['United States'],
  });
  assert.deepEqual(hyphenated('Winston-Salem, NC'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(hyphenated('Dallas/Fort Worth, TX'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(hyphenated('Winston-Salem, NC / Dallas/Fort Worth, TX'), { eligible: true, reason: 'onsite_location_allowed' });
});

test('a country after a spaced slash or dash stays with its own place', () => {
  const berlinUs = buildWorkplacePolicy({
    onsite_locations: ['Berlin', 'Toronto', 'Office City'],
    onsite_countries: ['United States'],
    remote_countries: ['United States'],
  });
  for (const location of ['Berlin - Germany', 'Berlin / Germany', 'Berlin – Germany', 'Berlin — Germany', 'Berlin - DE', 'Toronto - Canada']) {
    assert.equal(berlinUs(location).reason, 'onsite_country_restricted', location);
  }
  assert.equal(berlinUs('Berlin, Germany').reason, 'onsite_country_restricted');
  assert.deepEqual(berlinUs('Berlin, TX'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(berlinUs('Office City - United States'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(berlinUs('Office City, SC - USA'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(berlinUs('Berlin - Germany / Office City, SC'), { eligible: true, reason: 'onsite_location_allowed' });

  const germany = buildWorkplacePolicy({
    onsite_locations: ['Berlin'],
    onsite_countries: ['Germany'],
    remote_countries: ['Germany'],
  });
  assert.deepEqual(germany('Berlin - Germany'), { eligible: true, reason: 'onsite_location_allowed' });
  assert.deepEqual(germany('Berlin / DE'), { eligible: true, reason: 'onsite_location_allowed' });
});

test('a workplace suffix after a country keeps it with its place', () => {
  const berlinUs = buildWorkplacePolicy({
    onsite_locations: ['Berlin'],
    onsite_countries: ['United States'],
    remote_countries: ['United States'],
  });
  for (const location of ['Berlin - Germany (Hybrid)', 'Berlin / Germany (Onsite)', 'Berlin - DE (Hybrid)']) {
    assert.equal(berlinUs(location).reason, 'onsite_country_restricted', location);
  }

  const germany = buildWorkplacePolicy({
    onsite_locations: ['Berlin'],
    onsite_countries: ['Germany'],
    remote_countries: ['Germany'],
  });
  assert.deepEqual(germany('Berlin - Germany (Hybrid)'), { eligible: true, reason: 'onsite_location_allowed' });
});

// #8986: a US town can share a country's name. The state after the comma puts
// it in the US, so the country word is the town's and the place is home.
test('a US town named like a country is read by its state, not as the country', () => {
  const us = buildWorkplacePolicy({
    remote_countries: ['United States'],
    onsite_locations: ['Jersey City', 'New Jersey', 'NJ', 'Lebanon', 'Peru', 'Mexico', 'Poland', 'St Helier', 'Beirut', 'Germany', 'Tbilisi'],
  });
  for (const location of [
    'Jersey City, NJ',
    'Jersey City, New Jersey',
    'Jersey City, NJ (Hybrid)',
    'Lebanon, PA',
    'Lebanon, Pennsylvania',
    'Peru, IN',
    'Mexico, MO',
    'Poland, OH',
  ]) {
    assert.deepEqual(us(location), { eligible: true, reason: 'onsite_location_allowed' }, location);
  }
  // The country itself, a city in it, and a country written with its own ISO
  // code stay foreign. Georgia is a state and a country, so it is not read as US.
  for (const location of ['St Helier, Jersey', 'Beirut, Lebanon', 'Germany, DE', 'Tbilisi, Georgia']) {
    assert.equal(us(location).reason, 'onsite_country_restricted', location);
  }

  // A policy for the country does not claim the US town.
  const lebanon = buildWorkplacePolicy({
    remote_countries: ['Lebanon'],
    onsite_locations: ['Lebanon'],
  });
  assert.equal(lebanon('Lebanon, PA').reason, 'onsite_country_restricted');
});

// A full state name can itself carry a country word ("New Jersey", "New
// Mexico"). It is read before the town's country words, so the state's own
// words do not make the place foreign.
test('a full state name with a country word in it keeps the place in the US', () => {
  const us = buildWorkplacePolicy({
    remote_countries: ['United States'],
    onsite_locations: ['Newark', 'Albuquerque', 'Lebanon', 'St Helier', 'Mexico City'],
  });
  for (const location of ['Newark, New Jersey', 'Albuquerque, New Mexico', 'Lebanon, New Jersey']) {
    assert.deepEqual(us(location), { eligible: true, reason: 'onsite_location_allowed' }, location);
  }
  // The bare country word is not a state name: these stay foreign.
  for (const location of ['St Helier, Jersey', 'Mexico City, Mexico']) {
    assert.equal(us(location).reason, 'onsite_country_restricted', location);
  }
});

// A listed town's own short words are ISO codes too: "de" (Germany), "la"
// (Laos), "can" (Canada). Read as countries, they rejected the listed town
// itself when the board gave only its name. #6871 fixed the same misreading for
// US state codes.
for (const [location, country, onsite] of [
  ['Palma de Mallorca', 'Spain', ['Palma de Mallorca']],
  ['PALMA DE MALLORCA', 'Spain', ['Palma de Mallorca']],
  ['Hybrid - Palma de Mallorca', 'Spain', ['Palma de Mallorca']],
  ['La Rochelle', 'France', ['La Rochelle']],
  ['Centre, La Rochelle', 'France', ['La Rochelle']],
  ['Can Tho', 'Vietnam', ['Can Tho']],
  ['La Crosse', 'United States', ['La Crosse']],
  ['Villeneuve-la-Garenne', 'France', ['Villeneuve-la-Garenne']],
  // The town and its province share a name.
  ['Can Tho, Can Tho', 'Vietnam', ['Can Tho']],
  // Every listed town counts, also when one name holds another.
  ['La Rochelle', 'France', ['Villeneuve-la-Garenne', 'La Rochelle']],
  ['La Rochelle de Valmora', 'France', ['La Rochelle', 'La Rochelle de Valmora']],
  // Fictional: a letter outside a-z, in the word after the code and in the first.
  ['La Łąka', 'Poland', ['La Łąka']],
  ['Łąka de Valmora', 'Poland', ['Łąka de Valmora']],
]) {
  test(`a short word in a listed town name is not a country: ${location}, listed as ${onsite.join(' + ')}`, () => {
    const policy = buildWorkplacePolicy({ onsite_locations: onsite, remote_countries: [country] });
    assert.deepEqual(policy(location), { eligible: true, reason: 'onsite_location_allowed' });
  });
}

// Controls: these read the same with and without the rule above.
const ALLOWED = { eligible: true, reason: 'onsite_location_allowed' };
const FOREIGN = { eligible: false, reason: 'onsite_country_restricted' };
for (const [location, country, onsite, verdict] of [
  ['Valencia VE', 'Spain', ['Valencia'], FOREIGN],
  ['Valencia VE HQ', 'Spain', ['Valencia'], FOREIGN],
  ['VE Valencia', 'Spain', ['Valencia'], FOREIGN],
  ['La Rochelle VE', 'France', ['La Rochelle'], FOREIGN],
  // A code that ends the entry is the user's own country or state, not the name.
  ['Lebanon, PA', 'United States', ['Lebanon, PA'], ALLOWED],
  ['Stuttgart, DE-BW', 'Germany', ['Stuttgart, DE'], ALLOWED],
  ['Toronto, Ontario, CA', 'United States', ['Ontario, CA'], FOREIGN],
  ['Toronto, Ontario CA', 'United States', ['Ontario CA'], FOREIGN],
  // So is a code before a comma or a postcode.
  ['VE, Valencia', 'Spain', ['VE, Valencia'], FOREIGN],
  ['DE 10115 Berlin', 'Spain', ['DE 10115 Berlin'], FOREIGN],
  // An allowed country's code stays, also when another word follows it.
  ['Stuttgart, DE-BW', 'Germany', ['Stuttgart, DE-BW'], ALLOWED],
  ['DE Berlin or Paris FR', 'Germany', ['DE Berlin'], ALLOWED],
  // A country the user wrote into the entry is a whole word, not short words.
  ['La Rochelle, France or Valencia VE', 'France', ['La Rochelle, France'], ALLOWED],
  // Only whole words that are codes count: "Finland" holds "and" (Andorra), "new"
  // is no code, and "La Valmora" is not in "Angola Valmora".
  ['Finland Valmora', 'Spain', ['Finland Valmora'], FOREIGN],
  ['Valmora, New Zealand', 'Spain', ['Valmora, New Zealand'], FOREIGN],
  ['Valencia, Angola Valmora', 'Spain', ['Valencia', 'La Valmora'], FOREIGN],
  // A one-word entry is the code itself: "CA" listed for California.
  ['Cedar Grove, ON, CA', 'United States', ['CA'], FOREIGN],
  // A home code or a US state beside a listed town reads as before.
  ['Berlin, DE', 'Germany', ['Berlin'], ALLOWED],
  ['DE-Berlin', 'Germany', ['Berlin'], ALLOWED],
  ['Stuttgart, DE-BW', 'Germany', ['Stuttgart'], ALLOWED],
  ['Austin, TX', 'United States', ['Austin'], ALLOWED],
  ['Wilmington, DE', 'United States', ['Wilmington'], ALLOWED],
  ['La Crosse, WI', 'United States', ['La Crosse'], ALLOWED],
  // The state still decides: Wisconsin is not in Germany, and "CA" after a
  // listed "LA Office" is California, not Canada.
  ['La Crosse, Wisconsin', 'Germany', ['La Crosse'], FOREIGN],
  ['LA Office, CA', 'United States', ['LA Office'], ALLOWED],
  ['Remote - BR São Paulo', 'Brazil', ['São Paulo'], { eligible: true, reason: 'remote_region_allowed' }],
]) {
  test(`unchanged by the town-name rule: ${location} is ${verdict.eligible ? 'accepted' : 'rejected'} for ${country}, listed as ${onsite.join(' + ')}`, () => {
    const policy = buildWorkplacePolicy({ onsite_locations: onsite, remote_countries: [country] });
    assert.deepEqual(policy(location), verdict);
  });
}
