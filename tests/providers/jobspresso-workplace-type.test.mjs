// Jobspresso lists only remote jobs and marks every row isRemote. workplaceType
// is the field workplace_filter reads, so a filter with include_unknown:false
// dropped every Jobspresso row as unknown before this field was set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJobspressoFeed } from '../../providers/jobspresso.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const FEED = `<rss><channel><item>
  <title>Engineer</title>
  <link>https://jobspresso.co/job/engineer/</link>
  <job_listing:company>Fixture</job_listing:company>
  <job_listing:location>Europe</job_listing:location>
</item></channel></rss>`;

test('Jobspresso rows carry workplaceType remote', () => {
  const job = parseJobspressoFeed(FEED)[0];
  assert.equal(job.isRemote, true);
  assert.equal(job.workplaceType, 'remote');
});

test('Jobspresso rows pass a remote-only workplace_filter with include_unknown false', () => {
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  const job = parseJobspressoFeed(FEED)[0];
  assert.equal(strict(job.workplaceType), true);
  assert.equal(hybridOnly(job.workplaceType), false);
});
