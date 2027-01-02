import assert from 'node:assert/strict';
import { test } from 'node:test';

import greenhouse from '../../providers/greenhouse.mjs';

const entry = { name: 'Example', careers_url: 'https://job-boards.greenhouse.io/example' };
const valid = {
  id: 1,
  title: 'Software Engineer',
  absolute_url: 'https://job-boards.greenhouse.io/example/jobs/1',
  first_published: '2026-11-20T10:00:00Z',
};
const undated = {
  id: 2,
  title: 'Data Engineer',
  absolute_url: 'https://job-boards.greenhouse.io/example/jobs/2',
  first_published: { toString: null },
};

test('greenhouse omits workplaceType without an unambiguous single-select Location Type', async () => {
  const remote = { name: 'Location Type', value_type: 'single_select', value: 'Remote' };
  const cases = [
    undefined, remote, [null],
    [{ ...remote, name: 'Team' }],
    [{ ...remote, value_type: 'text' }],
    [{ ...remote, value: ['Remote'] }],
    [{ ...remote, value: null }],
    [{ ...remote, value: 'Hybrid (Travel-Required)' }],
    [remote, { ...remote, value: 'Flexible' }],
    [remote, { ...remote, value: 'On-Site' }],
  ];
  for (const metadata of cases) {
    const posting = {
      ...valid, title: 'Remote Engineer', location: { name: 'Hybrid' },
      offices: [{ name: 'On-Site' }], content: 'Remote', metadata,
    };
    const [job] = await greenhouse.fetch(entry, { fetchJson: async () => ({ jobs: [posting] }) });
    assert.equal('workplaceType' in job, false, JSON.stringify(metadata));
  }
});

for (const method of ['fetch', 'fetchListing']) {
  test(`greenhouse ${method} keeps usable jobs among malformed rows`, async () => {
    const jobs = await greenhouse[method](entry, {
      fetchJson: async () => ({
        jobs: [
          null,
          valid,
          false,
          { title: 'Bad URL', absolute_url: {} },
          { absolute_url: 'https://job-boards.greenhouse.io/example/jobs/3' },
          { title: {}, absolute_url: 'https://job-boards.greenhouse.io/example/jobs/4' },
          { title: ' \t ', absolute_url: 'https://job-boards.greenhouse.io/example/jobs/5' },
          undated,
        ],
      }),
    });

    assert.deepEqual(jobs.map(({ title, url, postedAt }) => ({ title, url, postedAt })), [
      { title: valid.title, url: valid.absolute_url, postedAt: Date.parse(valid.first_published) },
      { title: undated.title, url: undated.absolute_url, postedAt: undefined },
    ]);
  });
}
