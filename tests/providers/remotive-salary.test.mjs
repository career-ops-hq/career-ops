// tests/providers/remotive-salary.test.mjs
// The Remotive feed's salary text must reach Job.salary (annual figures only).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const remotive = (await import(new URL('../../providers/remotive.mjs', import.meta.url).href)).default;

const feed = (salary) => ({
  jobs: [{
    title: 'ML Engineer',
    url: 'https://remotive.com/remote-jobs/ml-engineer-1',
    company_name: 'Acme',
    candidate_required_location: 'Worldwide',
    publication_date: '2026-10-27T12:56:13',
    job_type: 'full_time',
    ...(salary === undefined ? {} : { salary }),
  }],
});

const fetchOne = async (payload) => {
  const jobs = await remotive.fetch({ name: 'Remotive' }, { fetchJson: async () => payload });
  return jobs[0];
};

test('an annual salary range with a currency code becomes Job.salary', async () => {
  const job = await fetchOne(feed('$90,000 - $120,000 USD'));
  assert.deepEqual(job.salary, { min: 90000, max: 120000, currency: 'USD' });
});

test('a single annual figure is min and max; a bare dollar sign leaves currency unset', async () => {
  const job = await fetchOne(feed('$150,000 a year'));
  assert.deepEqual(job.salary, { min: 150000, max: 150000 });
});

test('empty, hourly and unparseable salary text leaves salary off, other fields unchanged', async () => {
  for (const salary of ['', '$40/hr', 'competitive', undefined]) {
    const job = await fetchOne(feed(salary));
    assert.equal('salary' in job, false, `salary=${JSON.stringify(salary)}`);
    assert.equal(job.title, 'ML Engineer');
    assert.equal(job.employmentType, 'full_time');
  }
});
