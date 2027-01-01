import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInstahyreJob } from '../../providers/instahyre.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (locations) => ({
  id: 509281,
  title: 'Engineering Manager',
  public_url: 'https://www.instahyre.com/job-509281-engineering-manager/',
  locations,
  employer: { company_name: 'HighLevel' },
});

test('Instahyre Work From Home rows reach workplaceType independently of the location text', () => {
  const jobs = [row('Chennai,Work From Home'), row('Work From Home'), row('Bangalore'), row('Bangalore,Mumbai')]
    .map((r) => normalizeInstahyreJob(r));
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [true, true, true, true]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false]);
  assert.deepEqual(jobs.map((j) => j.location), ['Chennai, Remote', 'Remote', 'Bangalore', 'Bangalore, Mumbai']);
});

test('place-only Instahyre rows leave workplaceType unset', () => {
  for (const locations of ['Bangalore', '', undefined, null]) {
    assert.equal(Object.hasOwn(normalizeInstahyreJob(row(locations)), 'workplaceType'), false);
  }
});
