import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeArbeitnowJob } from '../../providers/arbeitnow.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (extra = {}) => ({
  title: 'Data Engineer',
  url: 'https://www.arbeitnow.com/jobs/x1',
  company_name: 'Acme',
  location: 'Berlin',
  ...extra,
});

test('Arbeitnow remote flag reaches workplaceType independently of the location text', () => {
  const jobs = [
    normalizeArbeitnowJob(row({ remote: true })),
    normalizeArbeitnowJob(row({ remote: false })),
    normalizeArbeitnowJob(row({})),
  ];
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [true, true, true]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, false, false]);
  assert.deepEqual(jobs.map((j) => j.location), ['Berlin, Remote', 'Berlin', 'Berlin']);
});

test('unlabelled Arbeitnow rows leave workplaceType unset', () => {
  for (const extra of [{}, { remote: false }, { remote: null }, { remote: 'true' }, { remote: 1 }]) {
    assert.equal(Object.hasOwn(normalizeArbeitnowJob(row(extra)), 'workplaceType'), false);
  }
});
