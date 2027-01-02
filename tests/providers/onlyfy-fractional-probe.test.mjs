import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/onlyfy.mjs';

test('onlyfy: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => {
      calls.push(1);
      const page = calls.length;
      const jobsData = {
        data: [{
          id: page,
          title: `Role ${page}`,
          jobAdUrl: `https://exampleco.onlyfy.jobs/en/jobs/${page}`,
          publishedAt: '2026-12-01T00:00:00Z',
          cityName: 'Berlin',
          positionTypeName: 'Full-time',
        }],
        meta: { currentPage: page, totalPages: 5, itemsPerPage: 1, totalItems: 5 },
      };
      const chunk = `"jobsData":${JSON.stringify(jobsData)}`;
      return `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`;
    },
  };
  const entry = { name: 'Example Onlyfy Co', careers_url: 'https://exampleco.onlyfy.jobs/en' };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
