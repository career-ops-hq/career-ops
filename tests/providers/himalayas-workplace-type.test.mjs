// Himalayas lists only remote jobs and marks every row isRemote. workplaceType
// is the field workplace_filter reads, so a filter with include_unknown:false
// dropped every Himalayas row as unknown before this field was set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHimalayasResponse } from '../../providers/himalayas.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

function parseRow() {
  return parseHimalayasResponse({
    jobs: [{
      title: 'Engineer',
      companyName: 'Fixture',
      locationRestrictions: ['Spain'],
      applicationLink: 'https://himalayas.app/companies/fixture/jobs/engineer',
    }],
  })[0];
}

test('Himalayas rows carry workplaceType remote', () => {
  const job = parseRow();
  assert.equal(job.isRemote, true);
  assert.equal(job.workplaceType, 'remote');
});

test('Himalayas rows pass a remote-only workplace_filter with include_unknown false', () => {
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  const job = parseRow();
  assert.equal(strict(job.workplaceType), true);
  assert.equal(hybridOnly(job.workplaceType), false);
});
