// Jobicy lists only remote jobs and marks every row isRemote. workplaceType
// is the field workplace_filter reads, so a filter with include_unknown:false
// dropped every Jobicy row as unknown before this field was set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJobicyResponse } from '../../providers/jobicy.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

function parseRow() {
  return parseJobicyResponse({
    jobs: [{
      jobTitle: 'Engineer',
      companyName: 'Fixture',
      jobGeo: 'Spain',
      url: 'https://jobicy.com/jobs/fixture-engineer',
      pubDate: '2026-11-05 10:00:00',
    }],
  })[0];
}

test('Jobicy rows carry workplaceType remote', () => {
  const job = parseRow();
  assert.equal(job.isRemote, true);
  assert.equal(job.workplaceType, 'remote');
});

test('Jobicy rows pass a remote-only workplace_filter with include_unknown false', () => {
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  const job = parseRow();
  assert.equal(strict(job.workplaceType), true);
  assert.equal(hybridOnly(job.workplaceType), false);
});
