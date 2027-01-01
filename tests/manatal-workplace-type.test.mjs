import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseManatalResponse } from '../providers/manatal.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const row = (id, extra = {}) => ({
  id,
  hash: `HASH${id}`,
  position_name: `Engineer ${id}`,
  location_display: 'Limassol, Cyprus',
  is_remote: null,
  ...extra,
});
const parse = (rows) => parseManatalResponse({ results: rows }, 'Acme', 'acme');

test('Manatal is_remote reaches workplace_filter', () => {
  const jobs = parse([
    row(1, { is_remote: true }),
    row(2, { is_remote: false }),
    row(3, { is_remote: null }),
    row(4),
  ]);
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', undefined, undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Limassol, Cyprus; Remote',
    'Limassol, Cyprus',
    'Limassol, Cyprus',
    'Limassol, Cyprus',
  ]);
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, false, false, false]);
  const relaxed = buildWorkplaceFilter({ allow: ['remote'] });
  assert.deepEqual(jobs.map((j) => relaxed(j.workplaceType)), [true, true, true, true]);
});
