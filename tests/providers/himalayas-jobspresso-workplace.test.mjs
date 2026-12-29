// Himalayas and Jobspresso list only remote jobs. Their location field names
// where a candidate may live ("Spain", "Europe", "Worldwide"), not the word
// Remote. Like Jobicy, each marks its rows isRemote so workplace_policy reads
// them as remote roles, not as offices outside onsite_locations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHimalayasResponse } from '../../providers/himalayas.mjs';
import { parseJobspressoFeed } from '../../providers/jobspresso.mjs';
import { buildLocationFilter } from '../../scan.mjs';

const workplace_policy = { onsite_locations: ['Madrid'], remote_countries: ['Spain'], remote_regions: ['Europe', 'Worldwide'] };
const filter = buildLocationFilter({ workplace_policy });
const admitted = (job) => filter(job.location, job.url, job.title, job);

const himalayasRow = (restrictions) => parseHimalayasResponse({
  jobs: [{ title: 'Engineer', companyName: 'Fixture', locationRestrictions: restrictions, applicationLink: 'https://himalayas.app/companies/fixture/jobs/engineer' }],
})[0];

const jobspressoRow = (location) => parseJobspressoFeed(
  `<rss><channel><item><title>Engineer</title><link>https://jobspresso.co/job/engineer/</link><job_listing:company>Fixture</job_listing:company><job_listing:location>${location}</job_listing:location></item></channel></rss>`,
)[0];

for (const restrictions of [['Spain'], ['Spain', 'Portugal']]) {
  test(`himalayas: a ${JSON.stringify(restrictions)} row passes a Spain workplace_policy as a remote role`, () => {
    const job = himalayasRow(restrictions);
    assert.equal(job.isRemote, true);
    assert.equal(job.location, restrictions.join(', '), 'the eligibility label is kept as written');
    assert.equal(admitted(job), true);
  });
}

test('himalayas: remote does not mean worldwide, a "United States" row stays out', () => {
  assert.equal(admitted(himalayasRow(['United States'])), false);
});

for (const location of ['Europe', 'Worldwide', 'Spain']) {
  test(`jobspresso: a "${location}" row passes a Spain workplace_policy as a remote role`, () => {
    const job = jobspressoRow(location);
    assert.equal(job.isRemote, true);
    assert.equal(job.location, location, 'the eligibility label is kept as written');
    assert.equal(admitted(job), true);
  });
}

test('jobspresso: remote does not mean worldwide, a "United States" row stays out', () => {
  assert.equal(admitted(jobspressoRow('United States')), false);
});
