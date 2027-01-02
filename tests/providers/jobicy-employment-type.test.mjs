// Jobicy's feed reports each posting's job type in jobTypeSlugs / jobType
// ("full-time" / "Full-Time", "Contract", ...), but parseJobicyResponse()
// never read it, so no Jobicy posting had an employmentType. Run:
// node --test tests/providers/jobicy-employment-type.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJobicyResponse } from '../../providers/jobicy.mjs';

const row = (extra) => ({
  jobTitle: 'Senior AI Engineer',
  companyName: 'Acme Corp',
  jobGeo: 'Worldwide',
  url: 'https://jobicy.com/jobs/senior-ai-engineer',
  pubDate: '2027-01-01T10:00:00+00:00',
  ...extra,
});

test('parseJobicyResponse maps jobTypeSlugs / jobType into employmentType', () => {
  const cases = [
    [['full-time'], ['Full-Time'], 'full_time'],
    [['part-time'], ['Part-Time'], 'part_time'],
    [['contract'], ['Contract'], 'contract'],
    [['internship'], ['Internship'], 'internship'],
  ];
  for (const [jobTypeSlugs, jobType, expected] of cases) {
    const [job] = parseJobicyResponse({ jobs: [row({ jobTypeSlugs, jobType })] });
    assert.equal(job.employmentType, expected, JSON.stringify(jobType));
    assert.equal(job.title, 'Senior AI Engineer');
  }
});

test('parseJobicyResponse reads jobType alone and leaves unknown types off', () => {
  const [contractOnly, textOnly] = parseJobicyResponse({
    jobs: [
      row({ url: 'https://jobicy.com/jobs/1', jobType: ['Contract'] }),
      row({ url: 'https://jobicy.com/jobs/2', jobTypeSlugs: ['full-time'] }),
    ],
  });
  assert.equal(contractOnly.employmentType, 'contract');
  assert.equal(textOnly.employmentType, 'full_time');

  const unknown = parseJobicyResponse({
    jobs: [
      row({ url: 'https://jobicy.com/jobs/3' }),
      row({ url: 'https://jobicy.com/jobs/4', jobTypeSlugs: [], jobType: [] }),
      row({ url: 'https://jobicy.com/jobs/5', jobTypeSlugs: ['volunteer'], jobType: ['Other'] }),
      row({ url: 'https://jobicy.com/jobs/6', jobType: 42 }),
    ],
  });
  assert.equal(unknown.length, 4);
  for (const job of unknown) assert.equal(Object.hasOwn(job, 'employmentType'), false, job.url);
});
