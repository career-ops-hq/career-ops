import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkdayResponse } from '../providers/workday.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const entry = { name: 'Acme', careers_url: 'https://acme.wd5.myworkdayjobs.com/Acme' };

const posting = (title, slug, remoteType, locationsText = 'Austin, TX') => ({
  title,
  externalPath: `/job/Austin/${slug}`,
  postedOn: 'Posted Today',
  locationsText,
  ...(remoteType === undefined ? {} : { remoteType }),
});

test('Workday remoteType reaches workplaceType', () => {
  const jobs = parseWorkdayResponse({ jobPostings: [
    posting('Data Engineer', 'Data-Engineer_R1001', 'Remote'),
    posting('Product Manager', 'Product-Manager_R1002', 'Hybrid'),
    posting('Support Analyst', 'Support-Analyst_R1003', 'On-site'),
    posting('Staff Engineer', 'Staff-Engineer_R1004', 'Fully Remote'),
    posting('Recruiter', 'Recruiter_R1005'),
    posting('Program Manager', 'Program-Manager_R1006', 'Partially Remote'),
  ] }, entry);
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', 'remote', undefined, 'hybrid']);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Austin, TX',
    'Austin, TX',
    'Austin, TX',
    'Austin, TX \u00b7 Remote',
    'Austin, TX',
    'Austin, TX',
  ]);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  const strict = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => remoteOnly(j.workplaceType)), [true, false, false, true, true, false]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, true, false, true]);
});

test('Workday leaves workplaceType unset when remoteType is absent or unknown', () => {
  for (const rt of [undefined, null, '', 'Unspecified']) {
    const job = parseWorkdayResponse({ jobPostings: [posting('Recruiter', 'Recruiter_R1005', rt)] }, entry)[0];
    assert.equal(Object.hasOwn(job, 'workplaceType'), false);
  }
});


test('Workday maps Partially Remote to hybrid', () => {
  const job = parseWorkdayResponse({ jobPostings: [posting('Program Manager', 'Program-Manager_R1006', 'Partially Remote')] }, entry)[0];
  assert.equal(job.workplaceType, 'hybrid');
  assert.equal(job.location, 'Austin, TX');
});


test('Workday maps In Person to onsite', () => {
  const job = parseWorkdayResponse({ jobPostings: [posting('Office Coordinator', 'Office-Coordinator_R1007', 'In Person')] }, entry)[0];
  assert.equal(job.workplaceType, 'onsite');
  assert.equal(job.location, 'Austin, TX');
  const strictOnsite = buildWorkplaceFilter({ allow: ['onsite'], include_unknown: false });
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  assert.equal(strictOnsite(job.workplaceType), true);
  assert.equal(remoteOnly(job.workplaceType), false);
});
