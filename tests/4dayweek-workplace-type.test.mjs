import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize4dwJob } from '../providers/4dayweek.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const parse = (extra) => normalize4dwJob({ title: 'Role', slug: 'role-1', locations: [{ city: 'Berlin', country: 'Germany' }], ...extra });

test('4 Day Week work_arrangement reaches workplace_filter', () => {
  const jobs = [
    parse({ work_arrangement: 'remote' }),
    parse({ work_arrangement: 'hybrid' }),
    parse({ work_arrangement: 'onsite' }),
    parse({ work_arrangement: 'flexible' }),
    parse({}),
  ];
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', undefined, undefined]);
  const allow = ['remote', 'hybrid'];
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false, false]);
});

test('4 Day Week falls back to the location work_arrangement and keeps location text unchanged', () => {
  const job = parse({ locations: [{ city: 'Berlin', country: 'Germany', work_arrangement: 'hybrid' }] });
  assert.equal(job.workplaceType, 'hybrid');
  assert.equal(job.location, 'Berlin, Germany');
  const remote = parse({ work_arrangement: 'remote' });
  assert.equal(remote.workplaceType, 'remote');
  assert.equal(remote.location, 'Berlin, Germany, Remote');
});
