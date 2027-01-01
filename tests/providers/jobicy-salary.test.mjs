// Jobicy's feed carries structured pay (salaryMin, salaryMax, salaryCurrency,
// salaryPeriod), but parseJobicyResponse() never read it, so no Jobicy posting
// had a salary and salary_filter passed every one. Run:
// node --test tests/providers/jobicy-salary.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJobicyResponse } from '../../providers/jobicy.mjs';

const row = (extra) => ({
  jobTitle: 'Principal Financial Analyst',
  companyName: 'Mission Lane',
  jobGeo: 'USA',
  url: 'https://jobicy.com/jobs/174237-principal-financial-analyst',
  pubDate: '2027-01-01T12:31:58+00:00',
  ...extra,
});

test('parseJobicyResponse maps the feed salary fields into an annual salary', () => {
  const [job] = parseJobicyResponse({
    jobs: [row({ salaryMin: 118000, salaryMax: 135000, salaryCurrency: 'usd', salaryPeriod: 'yearly' })],
  });
  assert.deepEqual(job.salary, { min: 118000, max: 135000, currency: 'USD' });
  assert.equal(job.title, 'Principal Financial Analyst');
  assert.equal(job.postedAt, Date.parse('2027-01-01T12:31:58+00:00'));
});

test('parseJobicyResponse annualizes a non-yearly period and fills a one-sided range', () => {
  const [monthly, oneSided, hourly] = parseJobicyResponse({
    jobs: [
      row({ url: 'https://jobicy.com/jobs/1', salaryMin: 5000, salaryMax: 6000, salaryCurrency: 'eur', salaryPeriod: 'monthly' }),
      row({ url: 'https://jobicy.com/jobs/2', salaryMin: 90000, salaryMax: null, salaryCurrency: 'USD', salaryPeriod: 'yearly' }),
      row({ url: 'https://jobicy.com/jobs/3', salaryMin: 50, salaryMax: 60, salaryCurrency: 'USD', salaryPeriod: 'hourly' }),
    ],
  });
  assert.deepEqual(monthly.salary, { min: 60000, max: 72000, currency: 'EUR' });
  assert.deepEqual(oneSided.salary, { min: 90000, max: 90000, currency: 'USD' });
  assert.deepEqual(hourly.salary, { min: 104000, max: 124800, currency: 'USD' });
});

test('parseJobicyResponse leaves salary off when the postings state no usable annual range', () => {
  const jobs = parseJobicyResponse({
    jobs: [
      row({ url: 'https://jobicy.com/jobs/1' }),
      row({ url: 'https://jobicy.com/jobs/2', salaryMin: 0, salaryMax: 0, salaryCurrency: 'USD', salaryPeriod: 'yearly' }),
      row({ url: 'https://jobicy.com/jobs/3', salaryMin: -5, salaryMax: '100', salaryCurrency: 'USD', salaryPeriod: 'yearly' }),
      row({ url: 'https://jobicy.com/jobs/4', salaryMin: 90000, salaryMax: 110000, salaryCurrency: 'USD' }),
      row({ url: 'https://jobicy.com/jobs/5', salaryMin: 90000, salaryMax: 110000, salaryCurrency: 'USD', salaryPeriod: 'fortnightly' }),
      row({ url: 'https://jobicy.com/jobs/6', salaryMin: true, salaryMax: false, salaryCurrency: 'USD', salaryPeriod: 'yearly' }),
    ],
  });
  assert.equal(jobs.length, 6);
  for (const job of jobs) assert.equal(Object.hasOwn(job, 'salary'), false, job.url);
});
