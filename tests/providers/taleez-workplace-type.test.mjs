// Taleez's /api/careez payload carries the posting's work model as the
// boolean `remote`. The provider only appended "Remote" to the location
// string, so workplaceType was never set and a workplace_filter reading it
// missed every remote Taleez posting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaleezResponse } from '../../providers/taleez.mjs';

test('parseTaleezResponse maps remote: true to workplaceType remote', () => {
  const jobs = parseTaleezResponse({
    jobs: [
      { id: 1, label: 'Backend Engineer', slug: 'backend-engineer', remote: true, location: { city: 'Toulouse', region: 'Occitanie', country: 'FR' } },
      { id: 2, label: 'Store Manager', slug: 'store-manager', remote: false, location: { city: 'Paris', region: 'Ile-de-France', country: 'FR' } },
      { id: 3, label: 'Office Lead', slug: 'office-lead', location: { city: 'Lyon', region: 'Auvergne-Rhone-Alpes', country: 'FR' } },
    ],
  }, 'ExampleCo', 'exampleco');
  const byTitle = Object.fromEntries(jobs.map((j) => [j.title, j]));
  assert.equal(byTitle['Backend Engineer'].workplaceType, 'remote');
  assert.equal(byTitle['Backend Engineer'].location, 'Toulouse, Occitanie, France, Remote');
  assert.equal('workplaceType' in byTitle['Store Manager'], false);
  assert.equal('workplaceType' in byTitle['Office Lead'], false);
});

test('only a literal remote: true sets workplaceType', () => {
  const jobs = parseTaleezResponse({
    jobs: [
      { id: 1, label: 'String Flag', slug: 'string-flag', remote: 'true' },
      { id: 2, label: 'Numeric Flag', slug: 'numeric-flag', remote: 1 },
    ],
  }, 'ExampleCo', 'exampleco');
  assert.equal(jobs.length, 2);
  for (const job of jobs) assert.equal('workplaceType' in job, false);
});
