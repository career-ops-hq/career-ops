import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLandingJob } from '../../providers/landingjobs.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (extra = {}) => ({
  title: 'Senior AI Engineer',
  url: 'https://landing.jobs/at/acme/senior-ai-engineer',
  locations: [{ city: 'Lisbon', country_code: 'PT' }],
  ...extra,
});

test('Landing.jobs remote flag reaches workplaceType independently of the location text', () => {
  const jobs = [
    normalizeLandingJob(row({ remote: true })),
    normalizeLandingJob(row({ remote: false })),
    normalizeLandingJob(row({})),
  ];
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [true, true, true]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, false, false]);
  assert.deepEqual(jobs.map((j) => j.location), ['Lisbon, PT, Remote', 'Lisbon, PT', 'Lisbon, PT']);
});

test('unlabelled Landing.jobs rows leave workplaceType unset', () => {
  for (const extra of [{}, { remote: false }, { remote: null }, { remote: 'true' }, { remote: 1 }]) {
    const job = normalizeLandingJob(row(extra));
    assert.equal(Object.hasOwn(job, 'workplaceType'), false);
  }
});
