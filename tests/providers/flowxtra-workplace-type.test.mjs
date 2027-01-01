import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFlowxtraJob } from '../../providers/flowxtra.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (extra = {}) => ({
  title: 'Data Engineer',
  urlJobApplay: 'https://flowxtra.com/jobs/1',
  name_company: 'Acme',
  city_company: 'Berlin',
  ...extra,
});

test('Flowxtra workplace reaches workplaceType independently of the location text', () => {
  const jobs = [
    normalizeFlowxtraJob(row({ workplace: 'Remote' })),
    normalizeFlowxtraJob(row({ workplace: 'Hybrid' })),
    normalizeFlowxtraJob(row({ workplace: 'On-site' })),
    normalizeFlowxtraJob(row({ workplace: 'On Site' })),
    normalizeFlowxtraJob(row({ workplace: '' })),
    normalizeFlowxtraJob(row({})),
  ];
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', undefined, undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), ['Berlin, Remote', 'Berlin', 'Berlin', 'Berlin', 'Berlin', 'Berlin']);
  const strict = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false, false, false]);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  assert.deepEqual(jobs.map((j) => remoteOnly(j.workplaceType)), [true, false, false, true, true, true]);
});

test('unlabelled Flowxtra rows leave workplaceType unset', () => {
  for (const extra of [{}, { workplace: null }, { workplace: 7 }, { workplace: 'Office' }]) {
    assert.equal(Object.hasOwn(normalizeFlowxtraJob(row(extra)), 'workplaceType'), false);
  }
});
