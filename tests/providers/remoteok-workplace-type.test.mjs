// RemoteOK lists only remote jobs and marks every row isRemote. workplaceType
// is the field workplace_filter reads, so a filter with include_unknown:false
// dropped every RemoteOK row as unknown before this field was set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import remoteok from '../../providers/remoteok.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

async function fetchRow() {
  const [job] = await remoteok.fetch(
    { name: 'RemoteOK Board', provider: 'remoteok' },
    { fetchJson: async () => [
      { last_updated: 1751500000, legal: 'API terms...' },
      {
        position: 'Engineer',
        company: 'Fixture',
        location: 'Worldwide',
        url: 'https://remoteok.com/remote-jobs/fixture-engineer',
      },
    ] },
  );
  return job;
}

test('RemoteOK rows carry workplaceType remote', async () => {
  const job = await fetchRow();
  assert.equal(job.isRemote, true);
  assert.equal(job.workplaceType, 'remote');
});

test('RemoteOK rows pass a remote-only workplace_filter with include_unknown false', async () => {
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  const hybridOnly = buildWorkplaceFilter({ allow: ['hybrid'], include_unknown: false });
  const job = await fetchRow();
  assert.equal(strict(job.workplaceType), true);
  assert.equal(hybridOnly(job.workplaceType), false);
});
