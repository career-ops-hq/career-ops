import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { countrySlot, homeCountryCodes, namesPlaceOutsideHome } from '../providers/_country.mjs';

const filter = buildLocationFilter({
  always_allow: ['united states'],
  block: ['india', 'bengaluru', 'canada', 'toronto', 'germany', 'berlin'],
});

test('a trailing ISO country code is not read as a US state', () => {
  for (const location of [
    'Bengaluru, Karnataka, IN',
    'Bengaluru, KA, IN',
    'Toronto, ON, CA',
    'Berlin, BE, DE',
  ]) {
    assert.equal(filter(location), false, `${location} stays blocked`);
  }
});

test('each place in a joined location gets its own country-code check', () => {
  for (const location of [
    'Bengaluru, Karnataka, IN; Remote',
    'Toronto, ON, CA · Vancouver, BC, CA',
    'Berlin, BE, DE; Bengaluru, KA, IN',
  ]) {
    assert.equal(filter(location), false, `${location} stays blocked`);
  }
  assert.equal(filter('Toronto, ON, CA · Austin, TX, US'), true, 'a US place in the list still passes');
  assert.equal(filter('Toronto, Canada; Austin TX, US'), true, 'a state before the country slot still passes');
  assert.equal(filter('Austin TX, US'), true);
  assert.equal(filter('Austin TX · Toronto, ON, CA'), true, 'a US state in an earlier place still passes');
  assert.equal(filter('Austin TX; Toronto, Canada'), true);
  assert.equal(filter('Santa Fe, NM; Toronto, Canada'), true, 'a two-letter word in the city is not a state');
  const perth = buildLocationFilter({ always_allow: ['united states'], block: ['perth'] });
  assert.equal(perth('Perth WA, AU'), false, 'a foreign country slot rules out a US state');
  assert.equal(perth('Perth WA, AU; Remote'), false);
  assert.equal(filter('Dublin, OH'), true, 'City, ST is not a country slot');
  assert.equal(filter('LA, CA'), true, 'two state codes are a city and a state');
  assert.equal(filter('LA, CA · Toronto, Canada'), true, 'a US city and state still passes beside a blocked place');
  assert.equal(filter('Brooklyn, NY, NY · Toronto, Canada'), true, 'a state code written twice is still a state');
});

test('a country name or a postal code in the country slot keeps a foreign place blocked and a US place allowed', () => {
  const block = buildLocationFilter({ always_allow: ['united states'], block: ['perth', 'chennai', 'milano', 'sydney', 'dresden', 'toronto'] });
  for (const location of [
    'Perth, WA, Australia',
    'Perth, WA, AU, 6000',
    'Perth, WA, Australia, 6000',
    'Chennai, TN, India',
    'Milano, MI, Italy, 20121',
    'Sydney, Nova Scotia, Canada, B1P 7B4',
    'Sydney, Nova Scotia, CA, B1P 7B4',
    'Perth, WA, Australia · Milano, MI, Italy',
    'Perth, WA, Australia / Milano',
    'Dresden, SN, Germany, DE 01067',
    'Toronto, ON, CA',
    'Remote, Usa, Oita, JP, Toronto, ON, CA',
  ]) {
    assert.equal(block(location), false, `${location} stays blocked`);
  }
  const usBlock = buildLocationFilter({ always_allow: ['united states'], block: ['charlotte', 'coconut creek', 'perth', 'cambridge', 'toronto', 'atlanta', 'chicago', 'austin', 'palo alto', 'sunnyvale'] });
  for (const location of [
    'Charlotte, NC, US, 28262',
    'Charlotte, NC, United States, 28262',
    'Coconut Creek, FL 33073',
    'Cambridge, Middlesex County, MA, 02139',
    'Perth, WA, Australia · Charlotte, NC, United States',
    'Austin, TX / Toronto, Canada',
    'Atlanta, GA, Georgia, 30303',
    'Chicago, USA, IL 60606',
    'Austin, TX, USA, Waterloo, ON, Canada',
    'Palo Alto, CA, USA, Bengaluru, Karnataka, India',
    'Sunnyvale, CA, USA, United Kingdom',
    'Austin, TX, U.S., Waterloo, ON, Canada',
    'Austin, TX, U.S.A., Waterloo, ON, Canada',
    'Austin, TX, U.S., Toronto, ON, CA',
  ]) {
    assert.equal(usBlock(location), true, `${location} passes as a US place`);
  }
});

test('a work mode after a country name or a postal code does not hide the country', () => {
  const block = buildLocationFilter({ always_allow: ['united states'], block: ['madrid', 'barcelona', 'perth', 'berlin'] });
  for (const location of [
    'Madrid, MD, Spain, Remote',
    'Madrid, MD, Spain, Hybrid',
    'Madrid, MD, Spain (Remote)',
    'Madrid, MD, Spain - Remote',
    'Barcelona, CT, Spain, Hybrid',
    'Perth, WA, Australia, Remote',
    'Perth, WA, Australia, 6000, Hybrid',
    'Berlin, DE, Germany, Remote',
  ]) {
    assert.equal(block(location), false, `${location} stays blocked`);
  }
  const usBlock = buildLocationFilter({ always_allow: ['united states'], block: ['new york', 'plymouth', 'atlanta', 'cambridge', 'remote', 'hybrid'] });
  for (const location of [
    'New York, NY, United States, Remote',
    'Plymouth, MI, United States, Hybrid',
    'Atlanta, GA, Georgia, Remote',
    'Cambridge, Middlesex County, MA, 02139, Hybrid',
    'Cambridge, Middlesex County, MA, 02139 (Hybrid)',
    'Cambridge, Middlesex County, MA, 02139-1234',
  ]) {
    assert.equal(usBlock(location), true, `${location} passes as a US place`);
  }
});

test('US states still rescue City, ST and City, ST, Country forms', () => {
  for (const location of ['Dublin, OH', 'Austin, TX, US', 'Columbus, OH, USA', 'Portland, OR, United States']) {
    assert.equal(filter(location), true, `${location} passes`);
  }
  const usBlock = buildLocationFilter({ always_allow: ['united states'], block: ['dublin'] });
  assert.equal(usBlock('Dublin, OH, US'), true);
  assert.equal(usBlock('Dublin, D, IE'), false);
});

// A work mode after the country slot (", Remote", ", Hybrid", " (Remote)",
// " - Remote") hid the slot: "Bengaluru, Karnataka, IN, Remote" read IN as
// Indiana and beat block again. SmartRecruiters appends ", Hybrid" itself and
// prints the country code in lower case.
test('a work mode after the country slot does not hide it', () => {
  for (const location of [
    'Bengaluru, Karnataka, IN, Remote',
    'Bengaluru, Karnataka, IN, Hybrid',
    'Bengaluru, KA, IN, Remote',
    'Bengaluru, Karnataka, IN (Remote)',
    'Bengaluru, Karnataka, IN - Remote',
    'Toronto, ON, CA, Hybrid/Remote',
    'Toronto, ON, ca, Remote',
    'Berlin, BE, DE, Hybrid',
    'Berlin, BE, de, Remote',
    'Bengaluru, Karnataka, IN, Remote; Toronto, ON, CA, Hybrid',
  ]) {
    assert.equal(filter(location), false, `${location} stays blocked`);
  }
  // block: [remote] rejects every one of these unless a US state wins.
  const remoteBlocked = buildLocationFilter({ always_allow: ['united states'], block: ['remote', 'hybrid'] });
  for (const location of ['Dublin, OH, Remote', 'LA, CA, Remote', 'Austin TX, US, Remote', 'Austin, TX, US (Remote)', 'Brooklyn, NY, NY, Hybrid', 'Columbus, OH - Remote']) {
    assert.equal(remoteBlocked(location), true, `${location} keeps its state`);
  }
  for (const location of ['Bengaluru, Karnataka, IN, Remote', 'Toronto, ON, CA (Hybrid)', 'Perth WA, AU, Remote']) {
    assert.equal(remoteBlocked(location), false, `${location} has no US state`);
  }
});

// The home check behind a Remote allow token or a remote title read the
// region and country codes of "City, Region, CC" as US states: CA, DE, IN,
// and MD in "Madrid, MD, ES". A US list with a Remote token therefore let in
// Canadian, German, Indian and Spanish postings it never named.
test('a foreign country slot is outside a US home', () => {
  const usRemote = buildLocationFilter({
    always_allow: ['United States', 'New York'],
    allow: ['Remote', 'United States', 'USA', 'Atlanta', 'New York'],
    block: ['India', 'Bengaluru', 'UK', 'London', 'Germany', 'France'],
  });
  const remoteTitle = 'Senior Engineer - Remote';
  for (const location of ['Toronto, ON, CA', 'Vancouver, BC, CA', 'Montreal, QC, CA', 'Pune, Maharashtra, IN', 'Hyderabad, TS, IN', 'Berlin, BE, DE', 'Madrid, MD, ES']) {
    assert.equal(usRemote(location, undefined, remoteTitle), false, `${location} with a remote title`);
  }
  for (const location of ['Remote - Toronto, ON, CA', 'Toronto, ON, CA, Remote', 'Toronto, ON, ca, Remote', 'Madrid, MD, ES, Remote']) {
    assert.equal(usRemote(location, undefined, 'Senior Engineer'), false, location);
  }
  for (const location of ['Austin, TX, US', 'Remote - Austin, TX, US', 'Dublin, OH, Remote', 'LA, CA', 'Baltimore, MD, US', 'Brooklyn, NY, NY']) {
    assert.equal(usRemote(location, undefined, remoteTitle), true, `${location} is in the US`);
  }
  const home = homeCountryCodes(['United States']);
  for (const location of ['Toronto, ON, CA', 'Madrid, MD, ES', 'Berlin, BE, DE, Hybrid', 'Pune, Maharashtra, IN (Remote)']) {
    assert.equal(namesPlaceOutsideHome(location, home), true, location);
  }
  for (const location of ['LA, CA', 'Dublin, OH, Remote', 'Austin TX, US', 'Baltimore, MD, US']) {
    assert.equal(namesPlaceOutsideHome(location, home), false, location);
  }
  // The same place is home for its own country.
  assert.equal(namesPlaceOutsideHome('Toronto, ON, CA', homeCountryCodes(['Canada'])), false);
  assert.equal(namesPlaceOutsideHome('Madrid, MD, ES', homeCountryCodes(['Spain'])), false);
});

test('countrySlot reads the country code that ends a place', () => {
  assert.deepEqual(countrySlot('Bengaluru, Karnataka, IN'), { code: 'in', head: 'Bengaluru, Karnataka' });
  assert.deepEqual(countrySlot('Toronto, ON, CA, Hybrid'), { code: 'ca', head: 'Toronto, ON' });
  assert.deepEqual(countrySlot('Austin TX, US (Remote)'), { code: 'us', head: 'Austin TX' });
  assert.deepEqual(countrySlot('Perth WA, AU'), { code: 'au', head: 'Perth WA' });
  for (const place of ['Dublin, OH', 'LA, CA', 'Brooklyn, NY, NY', 'Dublin, OH, Remote', 'Remote, IN', 'IN', 'Remote', '', 'Indianapolis, IN - Remote', 'Remote, Los Angeles, CA', 'Downtown, Austin, TX', 'Arlington, VA, DC']) {
    assert.equal(countrySlot(place), null, JSON.stringify(place));
  }
});

// A work mode before the place is no part of it, and a foreign slot hides only
// itself and its region: the US places beside it keep their state.
test('a foreign slot does not take a US state written beside it', () => {
  const home = homeCountryCodes(['United States']);
  const usRemote = buildLocationFilter({ always_allow: ['United States'], allow: ['Remote', 'United States', 'USA'] });
  for (const location of [
    'Remote, Los Angeles, CA', 'Remote, Indianapolis, IN', 'Remote, Baltimore, MD', 'Hybrid, Columbus, OH',
    'Downtown, Austin, TX', 'Midtown, New York, NY',
    'San Francisco, CA or Toronto, ON, CA', 'Austin, TX or Madrid, MD, ES', 'Seattle, WA or Perth, WA, AU',
    'Indianapolis, IN or Bengaluru, KA, IN', 'San Francisco, CA & Toronto, ON, CA', 'Pune, IN or Indianapolis, IN',
  ]) {
    assert.equal(namesPlaceOutsideHome(location, home), false, location);
    assert.equal(usRemote(location, undefined, 'Senior Engineer - Remote'), true, location);
  }
  const remoteBlocked = buildLocationFilter({ always_allow: ['united states'], block: ['remote', 'hybrid'] });
  for (const location of ['Remote, Los Angeles, CA', 'Hybrid, Columbus, OH', 'Downtown, Austin, TX']) {
    assert.equal(remoteBlocked(location), true, `${location} keeps its state`);
  }
  for (const location of ['Remote, Toronto, ON, CA', 'Hybrid, Bengaluru, KA, IN']) {
    assert.equal(namesPlaceOutsideHome(location, home), true, location);
    assert.equal(filter(location), false, `${location} stays blocked`);
  }
});

// An unassigned code is still a slot unless it is a US state code; places joined
// by "or" are read one by one; a slotted city is no other country's city; and a
// work mode inside the region part does not keep the region as a US state.
test('a slot stays authoritative beside alternatives, unassigned codes and work modes', () => {
  const modena = buildLocationFilter({ always_allow: ['United States'], block: ['Modena'] });
  assert.equal(modena('Modena, MO, EU'), false, 'MO before an EU slot is no Missouri');
  const usRemote = buildLocationFilter({ allow: ['Remote', 'United States'] });
  for (const location of ['Toronto, Canada or San Francisco, CA', 'San Francisco, CA or Toronto, Canada', 'Toronto, ON, CA and Austin, TX']) {
    assert.equal(usRemote(location, undefined, 'Engineer - Remote'), true, location);
  }
  const ukRemote = buildLocationFilter({ allow: ['Remote', 'United Kingdom'] });
  assert.equal(ukRemote('London, ON, CA', undefined, 'Engineer - Remote'), false, 'London, Ontario is not England');
  assert.equal(ukRemote('London, England', undefined, 'Engineer - Remote'), true);
  const home = homeCountryCodes(['United States']);
  for (const location of ['Madrid, MD - Remote, ES', 'Madrid, MD (Remote), ES']) {
    assert.equal(namesPlaceOutsideHome(location, home), true, location);
  }
  assert.equal(countrySlot('Modena, MO, EU')?.code, 'eu');
  assert.equal(countrySlot('Arlington, VA, DC'), null, 'DC is no country');
});

// A slot that resolves to no country keeps its city's evidence, and a resolved
// slot rules out only its own address, not a place before a spaced dash.
test('a slot rules out only the city it ends, and only when it names a country', () => {
  const us = homeCountryCodes(['United States']);
  assert.equal(namesPlaceOutsideHome('Berlin, BE, EU', us), true, 'Berlin still names Germany');
  const usRemote = buildLocationFilter({ allow: ['Remote', 'United States'] });
  assert.equal(usRemote('Berlin, BE, EU', undefined, 'Engineer - Remote'), false);
  const uk = homeCountryCodes(['United Kingdom']);
  assert.equal(namesPlaceOutsideHome('London - Paris, Île-de-France, FR', uk), false, 'London before the dash is still England');
  assert.equal(namesPlaceOutsideHome('London, ON, CA', uk), true);
  assert.equal(namesPlaceOutsideHome('London, ON - Canada, CA', uk), true, 'a country name after the dash is no second place');
  assert.equal(namesPlaceOutsideHome('London, ON - CA, CA', uk), true);
  assert.equal(namesPlaceOutsideHome('London, ON - Canada, Ontario, CA', uk), true, 'a country after a region code restates the address');
  assert.equal(namesPlaceOutsideHome('London, ON (Remote) - Canada, Ontario, CA', uk), true, 'a work mode before the dash hides no region code');
  assert.equal(namesPlaceOutsideHome('London, ON, Hybrid - Canada, Ontario, CA', uk), true);
  assert.equal(namesPlaceOutsideHome('London - Singapore, Central Region, SG', uk), false, 'a city-state after the dash leaves London');
  assert.equal(namesPlaceOutsideHome('London, Greater London - Singapore, Central Region, SG', uk), false, 'a full London address before the dash is its own place');
  assert.equal(buildLocationFilter({ allow: ['Remote', 'United Kingdom'] })('London, Greater London - Singapore, Central Region, SG', undefined, 'Engineer - Remote'), true);
  assert.equal(namesPlaceOutsideHome('London, Middlesex County, ON, CA', uk), true, 'parts before the slot are one address');
  assert.equal(buildLocationFilter({ allow: ['Remote', 'United Kingdom'] })('London, Middlesex County, ON, CA', undefined, 'Engineer - Remote'), false);
  assert.equal(namesPlaceOutsideHome('Madrid, MD - Remote, ES', us), true);
  assert.equal(namesPlaceOutsideHome('Remote - Toronto, ON, CA', us), true);
});
