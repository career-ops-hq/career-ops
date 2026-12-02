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
