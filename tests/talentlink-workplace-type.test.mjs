import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJobsResponse, parseCriteria } from '../providers/talentlink.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const detailPage = 'https://acme.recruitmentplatform.com/details.html';
const criteria = parseCriteria({
  LOV1: { lovName: 'Location', items: [{ value: 1, label: 'Berlin' }] },
});
const opts = { detailPage, company: 'Acme', locations: criteria };

const row = (id, WorkMode) => ({
  id,
  jobFields: {
    id,
    jobTitle: `Role ${id}`,
    SLOVLIST1: 'Berlin',
    ...(WorkMode === undefined ? {} : { WorkMode }),
  },
});

const parse = (rows) => parseJobsResponse({ globals: { jobsCount: rows.length }, jobs: rows }, opts).jobs;

test('TalentLink WorkMode reaches workplace_filter', () => {
  const jobs = parse([
    row(1, ['Remote']),
    row(2, ['Hybrid']),
    row(3, ['On-site']),
    row(4, ['Remote', 'Hybrid']),
    row(5, []),
    row(6),
  ]);
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', undefined, undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Berlin · Remote',
    'Berlin · Hybrid',
    'Berlin',
    'Berlin · Remote · Hybrid',
    'Berlin',
    'Berlin',
  ]);
  const strict = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false, false, false]);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  assert.deepEqual(jobs.map((j) => remoteOnly(j.workplaceType)), [true, false, false, true, true, true]);
});
