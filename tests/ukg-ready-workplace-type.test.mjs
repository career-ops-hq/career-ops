import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRequisitions } from '../providers/ukg-ready.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const board = { origin: 'https://secure6.saashr.com', company: '1234567' };
const row = (id, extra = {}) => ({
  id,
  job_title: `Role ${id}`,
  location: { city: 'Springfield', state: 'IL', country: 'USA' },
  ...extra,
});
const parse = (rows) => parseRequisitions({ job_requisitions: rows, _paging: { total: rows.length } }, board, 'Example Co').rows.map((r) => r.job);

test('UKG Ready is_remote_job reaches workplace_filter', () => {
  const jobs = parse([
    row(1, { is_remote_job: true, selected_loc_value_for_cp_display: 'Remote - United States' }),
    row(2, { is_remote_job: false }),
    row(3),
  ]);
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), ['Remote - United States', 'Springfield, IL, USA', 'Springfield, IL, USA']);
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, false, false]);
});
