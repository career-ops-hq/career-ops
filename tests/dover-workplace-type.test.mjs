import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDoverPage } from '../providers/dover.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const opts = { companyName: 'Acme', companySegment: 'Acme' };
const row = (id, workplace_type) => ({
  id,
  title: 'Engineer',
  locations: [],
  workplace_type,
  is_published: true,
  is_sample: false,
});
const parse = (rows) => parseDoverPage({ results: rows }, opts).jobs;

test('Dover workplace_type reaches workplace_filter', () => {
  const jobs = parse([
    row('r1', 'REMOTE'),
    row('h1', 'HYBRID'),
    row('o1', 'IN_OFFICE'),
    row('u1', 'UNKNOWN'),
    row('n1', undefined),
  ]);
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), ['Remote', '', '', '', '']);
  const allow = ['remote', 'hybrid'];
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false, false]);
  const lenient = buildWorkplaceFilter({ allow });
  assert.deepEqual(jobs.map((j) => lenient(j.workplaceType)), [true, true, false, true, true]);
});

test('Dover location text still renders from location_type and stays separate from workplace_type', () => {
  const [job] = parse([{
    id: 'x1',
    title: 'Engineer',
    locations: [{ location_type: 'HYBRID', location_option: { display_name: 'Berlin, Germany' }, name: 'Berlin, Germany', is_primary: true }],
    workplace_type: 'HYBRID',
    is_published: true,
    is_sample: false,
  }]);
  assert.equal(job.workplaceType, 'hybrid');
  assert.equal(job.location, 'Berlin, Germany (Hybrid)');
});
