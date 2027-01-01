import { test } from 'node:test';
import assert from 'node:assert/strict';
import gem, { parseRestResponse } from '../providers/gem.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const listResponse = (locationType) => [{
  data: {
    oatsExternalJobPostings: {
      jobPostings: [
        { extId: '1001', title: 'AI Engineer', locations: [{ name: 'San Francisco', isRemote: false }], job: { locationType } },
      ],
    },
  },
}];

async function parseGraphql(locationType) {
  const rows = await gem.fetch(
    { name: 'Retool', careers_url: 'https://jobs.gem.com/retool' },
    { fetchJson: async (_url, opts) => (JSON.parse(opts.body)[0].operationName === 'JobBoardList' ? listResponse(locationType) : []) },
  );
  return rows[0];
}

test('Gem job.locationType reaches workplace_filter', async () => {
  const jobs = [
    await parseGraphql('REMOTE'),
    await parseGraphql('HYBRID'),
    await parseGraphql('IN_OFFICE'),
    await parseGraphql(null),
  ];
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', undefined]);
  assert.deepEqual(jobs.map((j) => j.location), ['San Francisco', 'San Francisco', 'San Francisco', 'San Francisco']);
  const allow = ['remote', 'hybrid'];
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false]);
});

test('Gem REST location_type reaches workplaceType too', () => {
  const rows = parseRestResponse([
    { title: 'A', absolute_url: 'https://jobs.gem.com/acme/1', location_type: 'in_office', location: { name: 'Toronto, Canada' } },
    { title: 'B', absolute_url: 'https://jobs.gem.com/acme/2', location_type: 'hybrid', location: { name: 'Toronto, Canada' } },
    { title: 'C', absolute_url: 'https://jobs.gem.com/acme/3', location: { name: 'Toronto, Canada' } },
  ], 'Acme');
  assert.deepEqual(rows.map((r) => r.workplaceType), ['onsite', 'hybrid', undefined]);
  assert.deepEqual(rows.map((r) => r.location), ['Toronto, Canada', 'Toronto, Canada', 'Toronto, Canada']);
});
