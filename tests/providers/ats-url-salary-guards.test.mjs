// Offline regression tests for providers/ashby.mjs, greenhouse.mjs, lever.mjs, workable.mjs, and jobvite.mjs:
// - Ashby placeholder { minValue: 0, maxValue: 0 } ranges return null rather than emitting salary 0
// - Ashby formatLocation avoids substring match collisions (e.g. "Remotely in EU") when appending Remote
// - Allowlisted ATS URL resolution skips whitespace api overrides and rejects embedded credentials or non-default ports
// - Workable markdown fallback resolves the Details cell's [View](...) URL instead of an earlier title token
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ashby, { parseCompensation } from '../../providers/ashby.mjs';
import greenhouse from '../../providers/greenhouse.mjs';
import lever from '../../providers/lever.mjs';
import workable, { parseWorkableMarkdown, resolveWorkableSlug } from '../../providers/workable.mjs';
import jobvite, { resolveConfiguredEid, resolveSlug } from '../../providers/jobvite.mjs';

test('ashby parseCompensation rejects placeholder zero salary ranges and keeps real upper bounds', () => {
  assert.equal(parseCompensation({ compensation: { interval: '1 YEAR', minValue: 0, maxValue: 0, currency: 'USD' } }), null);
  assert.equal(parseCompensation({ compensation: { interval: '1 YEAR', minValue: 0, maxValue: null, currency: 'USD' } }), null);
  assert.equal(parseCompensation({
    compensation: {
      compensationTiers: [{
        components: [{ compensationType: 'Salary', interval: '1 YEAR', minValue: 0, maxValue: 0, currencyCode: 'USD' }],
      }],
    },
  }), null);

  const upperOnly = parseCompensation({ compensation: { interval: '1 YEAR', minValue: 0, maxValue: 150000, currency: 'USD' } });
  assert.deepEqual(upperOnly, {
    min: 0, max: 150000, currency: 'USD', period: 'year', posted: { min: 0, max: 150000 },
  });
});

test('ashby formatLocation uses word-boundary Remote detection so Remotely does not suppress Remote', async () => {
  const jobs = await ashby.fetch(
    { name: 'Acme', careers_url: 'https://jobs.ashbyhq.com/acme' },
    {
      fetchJson: async () => ({
        jobs: [{
          id: '1',
          title: 'Engineer',
          jobUrl: 'https://jobs.ashbyhq.com/acme/1',
          location: 'Remotely in Europe',
          isRemote: true,
        }],
      }),
    },
  );
  assert.equal(jobs[0].location, 'Remotely in Europe · Remote');
});

test('ATS providers fall back when api is blank whitespace and reject embedded credentials or custom ports', () => {
  assert.equal(
    ashby.detect({ name: 'Acme', api: '   ', careers_url: 'https://jobs.ashbyhq.com/acme' })?.url,
    'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true',
  );
  assert.equal(
    greenhouse.detect({ name: 'Acme', api: '   ', careers_url: 'https://job-boards.greenhouse.io/acme' })?.url,
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
  );
  assert.equal(
    lever.detect({ name: 'Acme', api: '   ', careers_url: 'https://jobs.lever.co/acme' })?.url,
    'https://api.lever.co/v0/postings/acme',
  );

  for (const [provider, url] of [
    [ashby, 'https://user:pass@api.ashbyhq.com/posting-api/job-board/acme'],
    [ashby, 'https://api.ashbyhq.com:8443/posting-api/job-board/acme'],
    [greenhouse, 'https://user:pass@boards-api.greenhouse.io/v1/boards/acme/jobs'],
    [greenhouse, 'https://boards-api.greenhouse.io:8443/v1/boards/acme/jobs'],
    [lever, 'https://user:pass@api.lever.co/v0/postings/acme'],
    [lever, 'https://api.lever.co:8443/v0/postings/acme'],
  ]) {
    assert.equal(provider.detect({ name: 'Bad', api: url }), null, `expected null for ${url}`);
  }

  assert.equal(resolveWorkableSlug({ careers_url: 'https://user:pass@apply.workable.com/acme' }), null);
  assert.equal(resolveWorkableSlug({ careers_url: 'https://apply.workable.com:8443/acme' }), null);
  assert.equal(workable.detect({ name: 'Bad', api: 'https://user:pass@apply.workable.com/acme' }), null);

  assert.equal(resolveSlug(null), null);
  assert.equal(resolveSlug({ careers_url: 'https://user:pass@jobs.jobvite.com/acme' }), null);
  assert.equal(resolveSlug({ careers_url: 'https://jobs.jobvite.com:8443/acme' }), null);
  assert.equal(resolveConfiguredEid(null), null);
  assert.equal(resolveConfiguredEid({ api: 'https://app.jobvite.com:8443/CompanyJobs/Xml.aspx?c=abc' }), null);
  assert.equal(jobvite.detect({ name: 'Acme', careers_url: ' https://jobs.jobvite.com/acme ' })?.url, 'https://jobs.jobvite.com/acme');
});

test('workable parseWorkableMarkdown extracts the Details cell URL even if title mentions [View](...)', () => {
  const md = '| Build [View](https://evil.example/x) Tool | Eng | Remote | Full-time | | 2026-01-01 | [View](https://apply.workable.com/acme/jobs/view/123.md) |';
  const rows = parseWorkableMarkdown(md, 'Acme');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://apply.workable.com/acme/jobs/view/123');
});
