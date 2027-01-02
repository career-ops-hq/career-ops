// Working Nomads lists only remote jobs and marks every row isRemote. workplaceType
// is the field workplace_filter reads, so a filter with include_unknown:false
// dropped every Working Nomads row as unknown before this field was set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import workingnomads from '../../providers/workingnomads.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const payload = [{ title: 'Engineer', url: 'https://www.workingnomads.com/jobs/1', company_name: 'Fixture', location: 'Europe' }];
const fetchRows = () => workingnomads.fetch({}, { fetchJson: async () => payload });

test('Working Nomads rows carry workplaceType remote', async () => {
  const job = (await fetchRows())[0];
  assert.equal(job.isRemote, true);
  assert.equal(job.workplaceType, 'remote');
});

test('Working Nomads rows pass a remote-only workplace_filter with include_unknown false', async () => {
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  const job = (await fetchRows())[0];
  assert.equal(strict(job.workplaceType), true);
  assert.equal(hybridOnly(job.workplaceType), false);
});
