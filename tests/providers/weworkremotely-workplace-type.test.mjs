// We Work Remotely lists only remote jobs and marks every row isRemote.
// workplaceType is the field workplace_filter reads, so a filter with
// include_unknown:false dropped every We Work Remotely row as unknown before
// this field was set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWwrFeed } from '../../providers/weworkremotely.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

function parseRow() {
  return parseWwrFeed(`<rss><channel><item>
    <title>Fixture: Engineer</title>
    <link>https://weworkremotely.com/remote-jobs/fixture-engineer</link>
    <region>Europe Only</region>
  </item></channel></rss>`)[0];
}

test('We Work Remotely rows carry workplaceType remote', () => {
  const job = parseRow();
  assert.equal(job.isRemote, true);
  assert.equal(job.workplaceType, 'remote');
});

test('We Work Remotely rows pass a remote-only workplace_filter with include_unknown false', () => {
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  const job = parseRow();
  assert.equal(strict(job.workplaceType), true);
  assert.equal(hybridOnly(job.workplaceType), false);
});
