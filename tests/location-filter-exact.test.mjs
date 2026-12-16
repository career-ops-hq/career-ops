// `exact:` location keywords match the whole location string. A plain keyword
// cannot accept a bare "United States" without also accepting every
// "City, ST, United States" on-site posting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';

const config = {
  always_allow: ['Raleigh', 'New York, NY'],
  allow: ['Remote', 'exact:United States', 'EXACT: USA'],
  block: ['London'],
};

test('exact: admits a location that is only the keyword', () => {
  const accepts = buildLocationFilter(config);
  for (const location of ['United States', 'united states', '  United  States. ', 'USA', 'usa,']) {
    assert.equal(accepts(location, '', 'Engineer'), true, JSON.stringify(location));
  }
});

test('exact: does not admit a location that merely contains the keyword', () => {
  const accepts = buildLocationFilter(config);
  for (const location of ['San Francisco, CA, United States', 'Chicago, IL, USA', 'United States - Austin', 'Austin, TX']) {
    assert.equal(accepts(location, '', 'Engineer'), false, JSON.stringify(location));
  }
});

test('plain keywords and other tiers are unchanged next to exact:', () => {
  const accepts = buildLocationFilter(config);
  assert.equal(accepts('Remote - US', '', 'Engineer'), true);
  assert.equal(accepts('Raleigh, NC', '', 'Engineer'), true);
  assert.equal(accepts('London', '', 'Engineer'), false);
});

test('exact: in block rejects only the whole location', () => {
  const accepts = buildLocationFilter({ block: ['exact:Remote'] });
  assert.equal(accepts('Remote', '', 'Engineer'), false);
  assert.equal(accepts('Remote - US', '', 'Engineer'), true);
});

test('exact: never matches the URL hint', () => {
  // The Workday URL carries "United-States", but a path fragment is not a location.
  const accepts = buildLocationFilter({ allow: ['exact:united states'] });
  assert.equal(accepts('', 'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/United-States/Engineer_R1', 'Engineer'), false);
  assert.equal(accepts('United States', 'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/United-States/Engineer_R1', 'Engineer'), true);
});

test('a bare exact: matches nothing', () => {
  const accepts = buildLocationFilter({ allow: ['exact:'] });
  assert.equal(accepts('Paris', '', 'Engineer'), false);
  assert.equal(accepts('Remote', '', 'Engineer'), false);
});

test('an exact: country still counts as the home country', () => {
  const accepts = buildLocationFilter({ allow: ['Remote', 'exact:United States'] });
  for (const location of ['Remote (Hong Kong)', 'Remote, India']) {
    assert.equal(accepts(location, '', 'Engineer'), false, JSON.stringify(location));
  }
  assert.equal(accepts('Remote', '', 'Engineer'), true);
  assert.equal(accepts('Remote - US', '', 'Engineer'), true);
});

test('an exact: country in always_allow does not expand to US states', () => {
  const accepts = buildLocationFilter({ always_allow: ['exact:United States'], allow: ['Remote'] });
  assert.equal(accepts('United States', '', 'Engineer'), true);
  assert.equal(accepts('San Francisco, CA', '', 'Engineer'), false);
  assert.equal(accepts('Remote, India', '', 'Engineer'), false);
});

test('exact: does not widen through metro expansion', () => {
  const accepts = buildLocationFilter({ allow: ['exact:Austin, TX'], remote_title_fallback: false });
  assert.equal(accepts('Austin, TX', '', 'Engineer'), true);
  assert.equal(accepts('Round Rock, TX', '', 'Engineer'), false);
  // A plain keyword keeps its metro expansion.
  const plain = buildLocationFilter({ allow: ['Austin, TX'], remote_title_fallback: false });
  assert.equal(plain('Round Rock, TX', '', 'Engineer'), true);
});

test('a dotted exact: country alias still counts as the home country', () => {
  for (const entry of ['exact:U.S.', 'exact:U.S.A.', 'exact:United States.']) {
    const accepts = buildLocationFilter({ allow: ['Remote', entry] });
    assert.equal(accepts('Remote (Hong Kong)', '', 'Engineer'), false, entry);
    assert.equal(accepts('Remote', '', 'Engineer'), true, entry);
  }
});
