// tests/providers/appone-workplace-type.test.mjs
// appone's jobPosts carry workplaceType; it must reach the Job's workplaceType.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mod = await import(new URL('../../providers/appone.mjs', import.meta.url).href);
const { parseAppOneResponse } = mod;

const row = (id, workplaceType) => ({
  jobPostId: id,
  jobTitle: `Role ${id}`,
  location: 'Springfield, IL',
  datePosted: '2026-10-30T18:42:16Z',
  ...(workplaceType === undefined ? {} : { workplaceType }),
});

test('parseAppOneResponse maps workplaceType to workplaceType', () => {
  const jobs = parseAppOneResponse({ jobPosts: [
    row('a1', 'Remote'),
    row('a2', 'Hybrid'),
    row('a3', 'Onsite'),
  ] }, 'acme', 'Acme');
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite']);
});

test('unknown or missing workplaceType leaves the field unset and other fields unchanged', () => {
  const jobs = parseAppOneResponse({ jobPosts: [row('b1', 'Occasional travel'), row('b2')] }, 'acme', 'Acme');
  assert.equal('workplaceType' in jobs[0], false);
  assert.equal('workplaceType' in jobs[1], false);
  assert.equal(jobs[0].location, 'Springfield, IL');
  assert.equal(jobs[0].url, 'https://apply.appone.com/job/b1');
  assert.equal(jobs[0].postedAt, Date.parse('2026-10-30T18:42:16Z'));
  assert.equal('employmentType' in jobs[0], false);
});
