import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';

const chicagoOrRemoteUs = {
  always_allow: ['Chicago', 'Illinois', 'IL'],
  allow: ['Remote', 'Chicago', 'Illinois', 'IL'],
  block_hard: ['Canada'],
};

test('a bare US label passes when the posting is remote', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const loc of ['United States', 'USA', 'US', 'U.S.', 'U.S.A.', 'United States of America']) {
    assert.equal(accepts(loc, '', 'Analyst', { workplaceType: 'remote' }), true, loc);
    assert.equal(accepts(loc, '', 'Analyst', { isRemote: true }), true, `${loc} isRemote`);
  }
});

test('a bare US label stays rejected for hybrid, onsite, and unknown work mode', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const offer of [{ workplaceType: 'hybrid' }, { workplaceType: 'onsite' }, {}, undefined]) {
    assert.equal(accepts('United States', '', 'Analyst', offer), false, JSON.stringify(offer));
  }
});

test('a bare US label stays rejected when workplaceType is hybrid or onsite, even with isRemote', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  for (const workplaceType of ['hybrid', 'onsite']) {
    assert.equal(accepts('United States', '', 'Analyst', { workplaceType, isRemote: true }), false, workplaceType);
  }
  assert.equal(accepts('United States', '', 'Analyst', { workplaceType: 'remote', isRemote: false }), true);
});

test('a US label that says remote passes a list that names only the US', () => {
  // The list modes/_onboarding.md gives for "remote or hybrid in the US".
  const accepts = buildLocationFilter({ always_allow: ['United States', 'USA'], allow: ['United States', 'USA'] });
  for (const loc of ['Remote - US', 'Remote (US)', 'Remote, US', 'US; Remote', 'US Remote', 'US - Remote', 'Remote - U.S.', 'Fully Remote - US', 'Remote/US', 'Remote-US', 'US-Remote', 'Remote-U.S.', 'Fully-Remote-US']) {
    assert.equal(accepts(loc, '', 'Analyst'), true, loc);
    assert.equal(accepts(loc, '', 'Analyst', { workplaceType: 'remote' }), true, loc);
    assert.equal(accepts(loc, '', 'Analyst', { workplaceType: 'hybrid' }), false, `${loc} hybrid`);
  }
  for (const loc of ['US', 'Remote', 'Remote (Non-US)', 'Remote-Non-US', 'US - Non-Remote', 'US Remote-First', 'Remote-AUS', 'Remote - US or Canada', 'Remote - EMEA', 'Remote - Canada', 'Remote - AUS', 'Contact us']) {
    assert.equal(accepts(loc, '', 'Analyst'), false, loc);
  }
  const canada = buildLocationFilter({ allow: ['Canada'] });
  assert.equal(canada('Remote - US', '', 'Analyst'), false);
  const blocked = buildLocationFilter({ allow: ['United States'], block: ['US'] });
  assert.equal(blocked('Remote - US', '', 'Analyst'), false);
});

test('a remote non-US label stays rejected, and a non-US home list does not admit a bare US', () => {
  const accepts = buildLocationFilter(chicagoOrRemoteUs);
  assert.equal(accepts('Germany', '', 'Analyst', { workplaceType: 'remote' }), false);
  const germany = buildLocationFilter({ allow: ['Remote', 'Germany'] });
  assert.equal(germany('United States', '', 'Analyst', { workplaceType: 'remote' }), false);
});

test('a blocked bare US label stays blocked even when remote', () => {
  const accepts = buildLocationFilter({ ...chicagoOrRemoteUs, block: ['United States'] });
  assert.equal(accepts('United States', '', 'Analyst', { workplaceType: 'remote' }), false);
});

// Every region name homeCountryCodes knows (REGION_KEYWORD in providers/_country.mjs).
const REGIONS = [
  'EU', 'European Union', 'Europe', 'EMEA', 'APAC', 'Asia', 'Africa', 'LATAM',
  'North America', 'South America', 'Latin America', 'Worldwide', 'Global', 'International',
];
const US_NAMES = ['United States', 'United States of America', 'USA', 'US', 'U.S.', 'U.S', 'U.S.A.', 'U.S.A'];

test('a region next to the US in the list does not drop a remote US label', () => {
  // modes/_onboarding.md adds "Worldwide" and "Global" to `allow` for a yes to remote roles.
  const lists = [['Worldwide', 'Global'], ...REGIONS.map((region) => [region]), REGIONS];
  for (const regions of lists) {
    for (const [name, filter] of Object.entries({
      'US in both lists': { always_allow: ['United States', 'USA'], allow: ['United States', 'USA', ...regions] },
      'US in allow': { allow: [...regions, 'United States'] },
      'a US state': { allow: ['Illinois', ...regions] },
      'exact: US': { allow: ['exact:United States', ...regions] },
    })) {
      const accepts = buildLocationFilter(filter);
      for (const us of US_NAMES) {
        const where = `${us} with ${regions.join(', ')} (${name})`;
        for (const loc of [`Remote - ${us}`, `Remote (${us})`, `${us} Remote`, `${us}; Remote`]) {
          assert.equal(accepts(loc, '', 'Analyst'), true, `${loc}: ${where}`);
        }
        assert.equal(accepts(us, '', 'Analyst', { workplaceType: 'remote' }), true, `marked remote: ${where}`);
      }
      assert.equal(accepts('Remote - US', '', 'Analyst', { workplaceType: 'hybrid' }), false, `hybrid: ${regions} (${name})`);
      assert.equal(accepts('US', '', 'Analyst'), false, `no work mode: ${regions} (${name})`);
      for (const loc of ['Remote', 'Remote (Non-US)', 'Remote - US or Canada', 'Remote - Canada', 'Canada; Remote', 'Remote - India', 'Remote - AUS', 'Berlin, Germany', 'Toronto, ON, CA']) {
        assert.equal(accepts(loc, '', 'Analyst'), false, `${loc}: ${regions} (${name})`);
      }
    }
  }
});

test('a region admits a remote US label only when the list also names the US, and block still wins', () => {
  for (const region of REGIONS) {
    for (const allow of [[region], ['Canada', region], ['Germany', region]]) {
      const accepts = buildLocationFilter({ allow });
      assert.equal(accepts('Remote - US', '', 'Analyst'), false, allow.join(', '));
      assert.equal(accepts('US', '', 'Analyst', { workplaceType: 'remote' }), false, `${allow.join(', ')}, marked remote`);
    }
    const blocked = buildLocationFilter({ allow: ['United States', region], block: ['US'] });
    assert.equal(blocked('Remote - US', '', 'Analyst'), false, `US blocked, with ${region}`);
  }
});

test('a region next to the US still turns the home check off for a generic Remote entry', () => {
  const locations = ['Remote (Hong Kong)', 'Remote - Toronto', 'Remote - Berlin, Germany'];
  const usOnly = buildLocationFilter({ allow: ['United States', 'Remote'] });
  for (const loc of locations) assert.equal(usOnly(loc, '', 'Analyst'), false, loc);
  for (const region of REGIONS) {
    const accepts = buildLocationFilter({ allow: ['United States', 'Remote', region] });
    for (const loc of locations) assert.equal(accepts(loc, '', 'Analyst'), true, `${loc} with ${region}`);
  }
});
