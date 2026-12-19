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
