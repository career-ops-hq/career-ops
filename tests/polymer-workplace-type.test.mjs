import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePolymerPage } from '../providers/polymer.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const row = (id, remoteness_pretty) => ({
  id,
  title: `Engineer ${id}`,
  job_post_url: `https://jobs.polymer.co/acme/${id}`,
  display_location: null,
  city: 'Berlin',
  state_region: null,
  country: null,
  ...(remoteness_pretty === undefined ? {} : { remoteness_pretty }),
});
const parse = (rows) => parsePolymerPage({ items: rows, meta: {} }, 'Acme', 'acme').jobs;

test('Polymer remoteness_pretty reaches workplace_filter', () => {
  const jobs = parse([
    row(1, 'Remote'),
    row(2, 'Hybrid'),
    row(3, 'No remote'),
    row(4),
  ]);
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Remote (Berlin)',
    'Berlin',
    'Berlin',
    'Berlin',
  ]);
  const strict = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false]);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  assert.deepEqual(jobs.map((j) => remoteOnly(j.workplaceType)), [true, false, true, true]);
});
