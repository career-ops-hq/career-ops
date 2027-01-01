// Zoho Recruit's list records carry the posting's work model as the boolean
// `Remote_Job`. The provider only appended "Remote" to the location string,
// so workplaceType was never set and a workplace_filter reading it missed
// every remote Zoho Recruit posting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseZohoJobsPage } from '../../providers/zoho-recruit.mjs';

const BOARD = { origin: 'https://exampleco.zohorecruit.com' };
const page = (jobs) => `<input type="hidden" value="${JSON.stringify(jobs).replace(/"/g, '&#34;')}" id="jobs">`;

test('parseZohoJobsPage maps Remote_Job: true to workplaceType remote', () => {
  const jobs = parseZohoJobsPage(page([
    { id: '1', Posting_Title: 'QA Engineer', Remote_Job: true, City: null, State: null, Country: null },
    { id: '2', Posting_Title: 'Data Analyst', Remote_Job: true, City: 'Toronto', State: 'Ontario', Country: 'Canada' },
    { id: '3', Posting_Title: 'Office Manager', Remote_Job: false, City: 'Austin', State: 'TX', Country: 'USA' },
    { id: '4', Posting_Title: 'Support Lead', City: 'Austin', State: 'TX', Country: 'USA' },
  ]), BOARD, 'ExampleCo');
  const byTitle = Object.fromEntries(jobs.map((job) => [job.title, job]));
  assert.equal(byTitle['QA Engineer'].workplaceType, 'remote');
  assert.equal(byTitle['QA Engineer'].location, 'Remote');
  assert.equal(byTitle['Data Analyst'].workplaceType, 'remote');
  assert.equal(byTitle['Data Analyst'].location, 'Toronto, Ontario, Canada, Remote');
  assert.equal('workplaceType' in byTitle['Office Manager'], false);
  assert.equal('workplaceType' in byTitle['Support Lead'], false);
});

test('only a literal Remote_Job: true sets workplaceType', () => {
  const jobs = parseZohoJobsPage(page([
    { id: '1', Posting_Title: 'String Flag', Remote_Job: 'true' },
    { id: '2', Posting_Title: 'Numeric Flag', Remote_Job: 1 },
  ]), BOARD, 'ExampleCo');
  assert.equal(jobs.length, 2);
  for (const job of jobs) assert.equal('workplaceType' in job, false);
});
