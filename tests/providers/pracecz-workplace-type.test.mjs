// tests/providers/pracecz-workplace-type.test.mjs — workplaceType from workLocation.type.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeItem } from '../../providers/pracecz.mjs';

const item = (type) => ({
  metadata: { advertId: 'id-1', publishedAt: '2026-10-20T15:36:43+02:00' },
  advert: {
    title: 'Site Reliability Engineer',
    workLocation: { places: [{ city: 'Praha' }], ...(type === undefined ? {} : { type }) },
  },
  company: { publicName: 'Acme' },
});

test('FULL_REMOTE gets workplaceType remote and PARTIALLY_REMOTE gets hybrid', () => {
  const remote = normalizeItem(item('FULL_REMOTE'));
  assert.equal(remote.workplaceType, 'remote');
  assert.equal(remote.location, 'Remote, Praha');
  const hybrid = normalizeItem(item('PARTIALLY_REMOTE'));
  assert.equal(hybrid.workplaceType, 'hybrid');
  assert.equal(hybrid.location, 'Praha');
});

test('other or missing work types leave workplaceType unset', () => {
  for (const value of [undefined, 'ON_SITE']) {
    const job = normalizeItem(item(value));
    assert.equal('workplaceType' in job, false);
  }
});
