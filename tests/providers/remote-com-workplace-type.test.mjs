import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRemoteJobs } from '../../providers/remote-com.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (over = {}) => ({
  status: 'open',
  title: 'Operations Lead',
  location: 'EMEA',
  accepting_applications: true,
  public_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  workplace: 'remote',
  ...over,
});

test('Remote.com workplace code reaches workplaceType independently of the location text', () => {
  const jobs = parseRemoteJobs({ jobs: [
    row({ public_id: 'a1', workplace: 'remote' }),
    row({ public_id: 'a2', workplace: 'hybrid', location: 'NORAM' }),
    row({ public_id: 'a3', workplace: 'onsite', location: 'APAC' }),
    row({ public_id: 'a4', workplace: 'on-site', location: 'LATAM' }),
    row({ public_id: 'a5', workplace: 'office', location: 'EMEA' }),
    row({ public_id: 'a6', workplace: undefined, location: 'EMEA' }),
  ] });

  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', 'onsite', 'onsite', undefined]);
  assert.deepEqual(jobs.slice(0, 3).map((j) => j.location), [
    'Remote · EMEA (Europe, Middle East & Africa)',
    'Hybrid · NORAM (North America)',
    'On-site · APAC (Asia-Pacific)',
  ]);

  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => hybridOnly(j.workplaceType)), [false, true, false, false, false, false]);

  const onsiteOrUnknown = buildWorkplaceFilter({ allow: ['onsite'] });
  assert.deepEqual(jobs.map((j) => onsiteOrUnknown(j.workplaceType)), [false, false, true, true, true, true]);
});

test('Remote.com rows with an unknown or missing workplace stay unset', () => {
  const jobs = parseRemoteJobs({ jobs: [
    row({ public_id: 'b1', workplace: 'field' }),
    row({ public_id: 'b2', workplace: '' }),
    row({ public_id: 'b3', workplace: null }),
    row({ public_id: 'b4', workplace: 7 }),
  ] });

  assert.equal(jobs.length, 4);
  for (const job of jobs) assert.equal(Object.hasOwn(job, 'workplaceType'), false);
});
