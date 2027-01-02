// tests/providers/kalibrr-workplace-type.test.mjs — workplaceType from is_work_from_home.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeKalibrrJob } from '../../providers/kalibrr.mjs';

const row = (extra = {}) => ({ id: 9, name: 'Role', slug: 'r', ...extra });

test('is_work_from_home true gets workplaceType remote', () => {
  const job = normalizeKalibrrJob(row({ is_work_from_home: true, google_location: { address_components: { city: 'North Jakarta' } } }), 'X');
  assert.equal(job.workplaceType, 'remote');
  assert.equal(job.location, 'North Jakarta, Remote');
});

test('is_work_from_home false or missing leaves workplaceType unset', () => {
  const off = normalizeKalibrrJob(row({ is_work_from_home: false }), 'X');
  assert.equal('workplaceType' in off, false);
  const plain = normalizeKalibrrJob(row(), 'X');
  assert.equal('workplaceType' in plain, false);
});
