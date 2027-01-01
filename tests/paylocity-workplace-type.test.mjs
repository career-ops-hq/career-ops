// tests/paylocity-workplace-type.test.mjs — parsePaylocityBoard() derives the
// board's Remote/Hybrid work-mode label from IsRemote + IndeedRemoteType but
// only appended it to location, never setting workplaceType, so workplace_filter
// saw every Paylocity posting as unknown.
// Run: node --test tests/paylocity-workplace-type.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePaylocityBoard } from '../providers/paylocity.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const page = (pageData) => `<html><body>
  <script>window.pageData = ${JSON.stringify(pageData)};</script>
</body></html>`;
const row = (id, extra) => ({
  JobId: id,
  JobTitle: `Role ${id}`,
  LocationName: 'Denver, CO',
  ShouldDisplayLocation: true,
  JobLocation: { City: 'Denver', State: 'CO' },
  ...extra,
});

test('parsePaylocityBoard sets workplaceType from the Remote/Hybrid work-mode label', () => {
  const cases = [
    [5001, { IsRemote: true, IndeedRemoteType: 2 }, 'remote', 'Denver, CO, Remote'],
    [5002, { IsRemote: true, IndeedRemoteType: 1 }, 'hybrid', 'Denver, CO, Hybrid'],
    [5003, { IsRemote: true, IndeedRemoteType: 0 }, 'remote', 'Denver, CO, Remote'],
  ];
  const jobs = parsePaylocityBoard(page({ Jobs: cases.map(([id, extra]) => row(id, extra)) }), 'Acme');
  cases.forEach(([id, , expected, location], i) => {
    assert.equal(jobs[i].workplaceType, expected, `id ${id}`);
    assert.equal(jobs[i].location, location);
  });
});

test('parsePaylocityBoard leaves workplaceType unset without a work-mode label', () => {
  const cases = [
    [5101, { IsRemote: false }],
    [5102, { IsRemote: false, IndeedRemoteType: 2 }],
    [5103, { IsRemote: true }],
    [5104, { IsRemote: true, IndeedRemoteType: 7 }],
    [5105, {}],
  ];
  const jobs = parsePaylocityBoard(page({ Jobs: cases.map(([id, extra]) => row(id, extra)) }), 'Acme');
  for (const job of jobs) assert.equal('workplaceType' in job, false, job.title);
});

test('workplace_filter separates the Paylocity postings by their work mode', () => {
  const jobs = parsePaylocityBoard(page({ Jobs: [
    row(5201, { IsRemote: true, IndeedRemoteType: 2 }),
    row(5202, { IsRemote: true, IndeedRemoteType: 1 }),
    row(5203, { IsRemote: false }),
  ] }), 'Acme');
  const keepRemote = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.filter((j) => keepRemote(j.workplaceType)).map((j) => j.title), ['Role 5201']);
  const keepBoth = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.equal(jobs.filter((j) => keepBoth(j.workplaceType)).length, 2);
});
