import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBambooHRResponse } from '../providers/bamboohr.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const origin = 'https://acme.bamboohr.com';

test('BambooHR remote flags reach workplaceType independently of the location text', () => {
  const jobs = parseBambooHRResponse({
    result: [
      { id: '90', jobOpeningName: 'Lead Business Development Manager', location: { city: null, state: null },
        atsLocation: { country: 'Canada', state: 'Ontario', province: null, city: 'London' }, isRemote: null, locationType: '1' },
      { id: 22, jobOpeningName: 'Android Engineer', location: { city: 'Bengaluru', state: 'Karnataka' }, isRemote: 1 },
      { id: '83', jobOpeningName: 'Director - Commercial Sales', location: { city: 'London', state: 'Ontario' }, isRemote: null, locationType: '2' },
      { id: '15', jobOpeningName: 'IT Security Engineer', location: { city: 'Mayfair', state: 'London, City of' } },
    ],
  }, 'Acme', origin);
  assert.deepEqual(jobs.map(j => j.workplaceType), ['remote', 'remote', undefined, undefined]);
  assert.deepEqual(jobs.map(j => j.location), [
    'London, Ontario, Canada, Remote',
    'Bengaluru, Karnataka, Remote',
    'London, Ontario',
    'Mayfair, London, City of',
  ]);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map(j => remoteOnly(j.workplaceType)), [true, true, true, true]);
  assert.deepEqual(jobs.map(j => strict(j.workplaceType)), [true, true, false, false]);
});

test('BambooHR leaves workplaceType unset for an opening with no remote flag', () => {
  const [job] = parseBambooHRResponse({ result: [{ id: '7', jobOpeningName: 'Analyst', location: { city: 'Paris' } }] }, 'Acme', origin);
  assert.equal(Object.hasOwn(job, 'workplaceType'), false);
});
