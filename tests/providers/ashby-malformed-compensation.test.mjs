import assert from 'node:assert/strict';
import { test } from 'node:test';

import ashby, { parseCompensation } from '../../providers/ashby.mjs';

test('a malformed Ashby compensation component does not lose jobs on the board', async () => {
  const entry = { name: 'Example', careers_url: 'https://jobs.ashbyhq.com/example' };
  const jobUrl = (id) => `https://jobs.ashbyhq.com/example/${id}`;
  const jobs = await ashby.fetch(entry, {
    fetchJson: async () => ({
      jobs: [
        {
          title: 'Software Engineer',
          jobUrl: jobUrl('software'),
          compensation: {
            compensationTiers: [{
              components: [
                { compensationType: { toString: null }, minValue: 90000 },
                { compensationType: 'Salary', interval: '1 YEAR', minValue: { toString: null }, maxValue: '120000' },
              ],
            }],
          },
        },
        { title: 'Data Engineer', jobUrl: jobUrl('data') },
      ],
    }),
  });

  assert.deepEqual(jobs.map(({ url }) => url), [jobUrl('software'), jobUrl('data')]);
  assert.deepEqual(jobs[0].salary, {
    min: 120000, max: 120000, currency: '', period: 'year', posted: { max: 120000 },
  });
  assert.equal(jobs[1].salary, null);
});

test('Ashby rejects malformed flat salary values and inherited interval names', () => {
  assert.equal(parseCompensation({ compensation: { minValue: true, maxValue: [120000] } }), null);
  for (const interval of ['constructor', '__proto__']) {
    assert.equal(parseCompensation({ compensation: { interval, minValue: 120000 } }), null);
  }
});
