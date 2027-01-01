// Remote's /api/public/jobs payload carries each posting's employment_type
// ("Full-time", ...), but parseRemoteJobs() never read it, so no Remote.com
// posting had an employmentType. Run:
// node --test tests/providers/remote-com-employment-type.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRemoteJobs } from '../../providers/remote-com.mjs';

const row = (extra) => ({
  status: 'open',
  title: 'Operations Lead',
  location: 'EMEA',
  accepting_applications: true,
  public_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  workplace: 'remote',
  ...extra,
});

test('parseRemoteJobs maps employment_type into employmentType', () => {
  const cases = [
    ['Full-time', 'full_time'],
    ['Part-time', 'part_time'],
    ['Contract', 'contract'],
    ['Contractor', 'contract'],
    ['Temporary', 'temporary'],
    ['Internship', 'internship'],
  ];
  for (const [employment_type, expected] of cases) {
    const [job] = parseRemoteJobs({ jobs: [row({ employment_type })] });
    assert.equal(job.employmentType, expected, employment_type);
    assert.equal(job.title, 'Operations Lead');
    assert.equal(job.location, 'Remote · EMEA (Europe, Middle East & Africa)');
  }
});

test('parseRemoteJobs leaves employmentType off when employment_type names no known type', () => {
  const jobs = parseRemoteJobs({
    jobs: [
      row({ public_id: 'b1' }),
      row({ public_id: 'b2', employment_type: '' }),
      row({ public_id: 'b3', employment_type: null }),
      row({ public_id: 'b4', employment_type: 'Permanent' }),
      row({ public_id: 'b5', employment_type: 42 }),
    ],
  });
  assert.equal(jobs.length, 5);
  for (const job of jobs) assert.equal(Object.hasOwn(job, 'employmentType'), false, job.url);
});
