import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClearCompanyPage } from '../../providers/clearcompany.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (n, over = {}) => ({
  id: `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, '0')}`,
  positionTitle: `Engineer ${n}`,
  location: 'Springfield, IL',
  locations: [{ city: 'Springfield', subdivision: 'IL', country: 'US', isRemote: false }],
  applyLink: `https://jobs.clearcompany.com/careers/jobs/aaaaaaaa-0000-0000-0000-${String(n).padStart(12, '0')}/apply`,
  ...over,
});
const page = (rows) => ({ results: rows, currentPageIndex: 0, totalCount: rows.length, currentPageCount: rows.length });

test('ClearCompany isRemote location flag reaches workplaceType independently of the location text', () => {
  const { jobs } = parseClearCompanyPage(page([
    row(1, { location: '', locations: [{ city: 'Austin', subdivision: 'TX', country: 'US', isRemote: true }] }),
    row(2, { locations: [{ city: 'Austin', country: 'US', isRemote: false }, { city: 'Remote', country: 'US', isRemote: true }] }),
    row(3),
    row(4, { locations: [] }),
  ]), 'Acme');

  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Remote (Austin, TX, US)',
    'Springfield, IL',
    'Springfield, IL',
    'Springfield, IL',
  ]);

  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => remoteOnly(j.workplaceType)), [true, true, false, false]);

  const onsiteLoose = buildWorkplaceFilter({ allow: ['onsite'] });
  assert.deepEqual(jobs.map((j) => onsiteLoose(j.workplaceType)), [false, false, true, true]);
});

test('ClearCompany rows without a remote location flag leave workplaceType unset', () => {
  const { jobs } = parseClearCompanyPage(page([
    row(5, { locations: [{ city: 'Austin', country: 'US' }] }),
    row(6, { locations: [{ city: 'Austin', country: 'US', isRemote: 'true' }] }),
    row(7, { locations: undefined }),
  ]), 'Acme');

  assert.equal(jobs.length, 3);
  for (const job of jobs) assert.equal(Object.hasOwn(job, 'workplaceType'), false);
});
