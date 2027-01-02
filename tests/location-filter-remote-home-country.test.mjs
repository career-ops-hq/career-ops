import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';

// No country keyword: Illinois is the only home signal. "IL" stays a state.
const chicagoOrRemoteUs = {
  always_allow: ['Chicago', 'Illinois', 'IL'],
  allow: ['Remote', 'Chicago', 'Illinois', 'IL'],
  block_hard: ['Canada'],
};
const remoteGermany = { allow: ['Remote', 'Germany'] };
const remoteCanada = { allow: ['Remote', 'Canada'] };

test('a US list: a generic Remote token does not pass a place outside the US', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const loc of ['Remote (Hong Kong)', 'Remote - Poland', 'Remote, Germany', 'Remote - Toronto', 'Remote (London, UK)', 'Remote - Singapore', 'Remote - EMEA', 'Remote — Perth, Australia']) {
    assert.equal(accepts(loc, '', 'Analyst'), false, loc);
  }
});

test('a US list: Remote still passes US and unqualified remote locations', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const loc of ['Remote', 'Remote (US)', 'Remote - United States', 'Remote, USA', 'Remote - New Mexico', 'Remote - Atlanta, Georgia', 'Remote - Georgia', 'Remote - London, KY', 'Remote - Dublin, OH', 'Remote - US or Mexico']) {
    assert.equal(accepts(loc, '', 'Analyst'), true, loc);
  }
});

test('a German list: Remote passes German places and rejects others', () => {
  const accepts = buildLocationFilter(remoteGermany);
  for (const loc of ['Remote', 'Remote (Berlin)', 'Remote - Munich', 'Remote (Bremen, DE)', 'Remote - Europe']) {
    assert.equal(accepts(loc, '', 'Analyst'), true, loc);
  }
  for (const loc of ['Remote (Hong Kong)', 'Remote (US)', 'Remote - Austin, TX', 'Remote - Texas', 'Remote - London']) {
    assert.equal(accepts(loc, '', 'Analyst'), false, loc);
  }
});

test('a Canadian list: Remote passes Canadian cities and rejects US ones', () => {
  const accepts = buildLocationFilter(remoteCanada);
  for (const loc of ['Remote - Toronto', 'Remote - Victoria, BC', 'Remote, Canada']) {
    assert.equal(accepts(loc, '', 'Analyst'), true, loc);
  }
  for (const loc of ['Remote - Seattle, WA', 'Remote (US)', 'Remote - Bangalore']) {
    assert.equal(accepts(loc, '', 'Analyst'), false, loc);
  }
});

test('no home country to read: a generic Remote token matches as before', () => {
  for (const config of [{ allow: ['Remote'] }, { allow: ['Remote', 'Chicago'] }, { allow: ['Remote', 'Spain', 'Europe'] }]) {
    const accepts = buildLocationFilter(config);
    for (const loc of ['Remote (Hong Kong)', 'Remote — Perth, Australia', 'Remote']) {
      assert.equal(accepts(loc, '', 'Analyst'), true, `${JSON.stringify(config)} ${loc}`);
    }
  }
});

test('a specific allow match is not affected by the home check', () => {
  const accepts = buildLocationFilter({ allow: ['Remote', 'Chicago', 'United States'] });
  assert.equal(accepts('Chicago, IL', '', 'Analyst'), true);
  assert.equal(accepts('Chicago, IL; Remote - Poland', '', 'Analyst'), true);
});

test('block_hard still wins over a Remote match', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  assert.equal(accepts('Remote - Canada', '', 'Analyst'), false);
});

test('blank location handling is unchanged', () => {
  assert.equal(buildLocationFilter(chicagoOrRemoteUs)('', '', 'Analyst'), true);
  assert.equal(buildLocationFilter({ ...chicagoOrRemoteUs, strict: true })('', '', 'Analyst'), false);
});

test('a remote title does not rescue a place outside the home countries', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  assert.equal(accepts('Hong Kong', '', 'Analyst - Remote'), false);
  assert.equal(accepts('Singapore', '', 'Analyst - Remote'), false);
  assert.equal(accepts('Springfield', '', 'Analyst - Remote'), true);
  assert.equal(buildLocationFilter({ allow: ['Remote'] })('Hong Kong', '', 'Analyst - Remote'), true);
});

test('Georgia is ambiguous: foreign to a German list, home to a US one', () => {
  assert.equal(buildLocationFilter(remoteGermany)('Remote - Georgia', '', 'Analyst'), false);
  assert.equal(buildLocationFilter(remoteGermany)('Remote - Atlanta, Georgia', '', 'Analyst'), false);
  assert.equal(buildLocationFilter(chicagoOrRemoteUs)('Remote - Georgia', '', 'Analyst'), true);
});

test('a US marker in one segment does not hide a home city in another', () => {
  const accepts = buildLocationFilter(remoteGermany);
  assert.equal(accepts('Remote (Berlin); Remote (US)', '', 'Analyst'), true);
  assert.equal(accepts('Remote (London); Remote (US)', '', 'Analyst'), false);
  assert.equal(buildLocationFilter(chicagoOrRemoteUs)('Remote - London, KY', '', 'Analyst'), true);
});

test('a Workday URL hint naming a foreign place rejects a bare Remote', () => {
  const accepts = buildLocationFilter({ allow: ['Remote', 'United States'] });
  const url = (place) => `https://acme.wd1.myworkdayjobs.com/en-US/careers/job/${place}/Analyst_R-1`;
  assert.equal(accepts('Remote', url('Hong-Kong'), 'Analyst'), false);
  assert.equal(accepts('Remote', url('Austin-TX'), 'Analyst'), true);
  assert.equal(accepts('Remote', '', 'Analyst'), true);
  assert.equal(accepts('Remote, United States', url('Hong-Kong'), 'Analyst'), true);
});

test('a lone country code next to Remote names that country', () => {
  const us = buildLocationFilter({ allow: ['Remote', 'United States'] });
  assert.equal(us('Remote (FR)', '', 'Analyst'), false);
  assert.equal(us('Remote - BR', '', 'Analyst'), false);
  // CA, DE and IN are US state codes too: ambiguous, so a US list keeps them.
  assert.equal(us('Remote (CA)', '', 'Analyst'), true);
  assert.equal(us('Remote (US)', '', 'Analyst'), true);
  const accepts = buildLocationFilter(remoteGermany);
  assert.equal(accepts('Remote (DE)', '', 'Analyst'), true);
  assert.equal(accepts('Remote (FR)', '', 'Analyst'), false);
});

test('a state code in a Workday URL hint is a US place', () => {
  const accepts = buildLocationFilter(remoteGermany);
  const url = (place) => `https://acme.wd1.myworkdayjobs.com/en-US/careers/job/${place}/Analyst_R-1`;
  assert.equal(accepts('Remote', url('Austin-TX'), 'Analyst'), false);
  assert.equal(accepts('Remote', url('USA---New-York-NY'), 'Analyst'), false);
  assert.equal(accepts('Remote', url('Berlin'), 'Analyst'), true);
  // IN is India as well as Indiana: the hint is not rewritten.
  const india = buildLocationFilter({ allow: ['Remote', 'India'] });
  assert.equal(india('Remote', url('Bangalore-IN'), 'Analyst'), true);
});

// CA, DE, IN and CO are a US state and a country. With both at home, either one is home.
const SHARED_CODES = [
  ['Canada', ['Remote - San Francisco, CA; London, UK', 'Remote - Los Angeles, CA or Remote - Poland', 'Remote: Sacramento, CA or Berlin, Germany']],
  ['Germany', ['Remote - Wilmington, DE; London, UK', 'Remote - Dover, DE or Remote - Poland']],
  ['India', ['Remote - Indianapolis, IN; London, UK', 'Remote - Fort Wayne, IN or Remote - Poland']],
  ['Colombia', ['Remote - Denver, CO; London, UK', 'Remote - Boulder, CO or Remote - Poland']],
];

test('a second home country does not drop a US state that shares its code', () => {
  for (const [country, places] of SHARED_CODES) {
    for (const allow of [['Remote', 'United States'], ['Remote', 'United States', country], ['Remote', country, 'Texas']]) {
      const accepts = buildLocationFilter({ allow });
      for (const loc of places) assert.equal(accepts(loc, '', 'Analyst'), true, `${allow} ${loc}`);
      for (const loc of ['Remote - London, UK', 'Remote - Poland', 'Remote - Cagliari, CA, Italy', 'Remote - Madrid, MD, ES']) {
        assert.equal(accepts(loc, '', 'Analyst'), false, `${allow} ${loc}`);
      }
    }
  }
  const both = ['United States', 'Canada'];
  const accepts = buildLocationFilter({ always_allow: both, allow: [...both, 'Remote'] });
  assert.equal(accepts('Remote: Sacramento, CA or Berlin, Germany', '', 'Analyst'), true);
});

test('without the US at home, a shared code stays the home country and names no US state', () => {
  for (const [country, places] of SHARED_CODES) {
    const accepts = buildLocationFilter({ allow: ['Remote', country] });
    // Berlin is home for a German list, whatever stands beside it.
    for (const loc of places.filter(loc => !loc.includes(country))) assert.equal(accepts(loc, '', 'Analyst'), false, `${country} ${loc}`);
  }
  const canada = buildLocationFilter(remoteCanada);
  for (const loc of ['Remote - Toronto, CA; London, UK', 'Remote - Toronto, ON, CA; London, UK', 'Remote (CA)', 'Remote - San Francisco, CA']) {
    assert.equal(canada(loc, '', 'Analyst'), true, loc);
  }
  for (const loc of ['Remote - Austin, TX', 'Remote - Wilmington, DE; London, UK']) {
    assert.equal(canada(loc, '', 'Analyst'), false, loc);
  }
});
