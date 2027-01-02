// tests/providers/nofluffjobs-workplace-type.test.mjs — workplaceType from fullyRemote.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseNoFluffJobsResponse } from '../../providers/nofluffjobs.mjs';

const posting = (extra = {}) => ({
  title: 'Backend Engineer',
  name: 'ExampleCo',
  url: 'backend-engineer-exampleco',
  posted: 1781270000000,
  ...extra,
});

test('fullyRemote posting gets workplaceType remote', () => {
  const [job] = parseNoFluffJobsResponse({ postings: [posting({ fullyRemote: true, location: { places: [{ city: 'Kraków' }] } })] });
  assert.equal(job.workplaceType, 'remote');
  assert.equal(job.location, 'Remote, Kraków');
});

test('location.fullyRemote true also maps to remote', () => {
  const [job] = parseNoFluffJobsResponse({ postings: [posting({ location: { fullyRemote: true, places: [{ city: 'Warszawa' }] } })] });
  assert.equal(job.workplaceType, 'remote');
});

test('non-remote postings leave workplaceType unset', () => {
  const [job] = parseNoFluffJobsResponse({ postings: [posting({ fullyRemote: false, location: { places: [{ city: 'Gdańsk' }] } })] });
  assert.equal('workplaceType' in job, false);
  const [plain] = parseNoFluffJobsResponse({ postings: [posting({ location: { places: [{ city: 'Poznań' }] } })] });
  assert.equal('workplaceType' in plain, false);
});
