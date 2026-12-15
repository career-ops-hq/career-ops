// Bare "Remote" location is admitted only when the JD shows US hiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';

const cfg = {
  always_allow: ['United States', 'USA'],
  allow: ['United States', 'USA', 'Chicago', 'US'],
};
const raw = buildLocationFilter(cfg);
// v1.40 passes the whole offer as the 4th argument; the JD is offer.description.
const f = (loc, url, title, description) => raw(loc, url, title, description === undefined ? undefined : { description });

const US_JD = 'About the role. Example Co is hiring a Staff SRE. For US-based employees, the cash compensation range is $177,000 – $240,000. Benefits include...';
const EMEA_JD = 'This role is open to EMEA-only candidates. Salary $80,000 equivalent. Join our Europe team.';

test('bare Remote + US JD is admitted', () => {
  assert.equal(f('Remote', '', 'Staff SRE', US_JD), true);
  assert.equal(f('Remote - Anywhere', '', 'Staff SRE', US_JD), true);
  assert.equal(f('Fully Remote', '', 'Staff SRE', 'Pay $150K-$200K'), true);
});
test('bare Remote + EMEA-only JD is rejected', () => {
  assert.equal(f('Remote', '', 'Staff SRE', EMEA_JD), false);
});
test('bare Remote with no description is rejected as before', () => {
  assert.equal(f('Remote', '', 'Staff SRE'), false);
  assert.equal(f('Remote', '', 'Staff SRE', ''), false);
});
test('non-bare locations ignore the JD', () => {
  assert.equal(f('Berlin, Germany', '', 'Engineer', US_JD), false);
  assert.equal(f('Chicago, IL', '', 'Engineer'), true);
  assert.equal(f('United States', '', 'Engineer'), true);
  assert.equal(f('Remote, Germany', '', 'Engineer', US_JD), false);
});
test('global remote allowed by config still passes', () => {
  assert.equal(buildLocationFilter({ allow: ['Remote'] })('Remote', '', 'Engineer'), true);
});

// Greenhouse joins the location with its offices: "Remote · Remote".
test('remote-only joined locations count as bare', () => {
  assert.equal(f('Remote · Remote', '', 'Staff SRE', US_JD), true);
  assert.equal(f('Remote, Remote', '', 'Staff SRE', US_JD), true);
  assert.equal(f('Remote · Berlin', '', 'Staff SRE', US_JD), false);
});
