import assert from 'node:assert/strict';
import { pass, fail, results } from '../helpers.mjs';
import himalayas, { himalayasFilters, buildHimalayasSearchUrl } from '../../providers/himalayas.mjs';

async function check(name, run) {
  try {
    await run();
    pass(name);
  } catch (error) {
    fail(`${name}: ${error.message}`);
  }
}

const job = (id) => ({
  title: `Engineer ${id}`,
  companyName: 'Acme',
  locationRestrictions: [],
  applicationLink: `https://himalayas.app/companies/acme/jobs/${id}`,
});

await check('himalayasFilters returns empty object when no search keys are set', () => {
  assert.deepEqual(himalayasFilters({ name: 'Himalayas', provider: 'himalayas' }), {});
});

await check('himalayasFilters normalizes string, array, boolean, and numeric timezone filters', () => {
  const filters = himalayasFilters({
    name: 'Himalayas AI',
    provider: 'himalayas',
    q: '  AI Engineer  ',
    country: 'US',
    worldwide: true,
    exclude_worldwide: false,
    seniority: ['Mid-level', 'Senior'],
    employment_type: ['Full Time', 'Contractor'],
    company: ['linear', 'stripe'],
    timezone: -5,
    sort: 'recent',
  });
  assert.deepEqual(filters, {
    q: 'AI Engineer',
    country: 'US',
    worldwide: true,
    exclude_worldwide: false,
    seniority: 'Mid-level,Senior',
    employment_type: 'Full Time,Contractor',
    company: 'linear,stripe',
    timezone: '-5',
    sort: 'recent',
  });
});

await check('himalayasFilters rejects invalid sort, non-boolean flags, and control chars', () => {
  assert.throws(() => himalayasFilters({ name: 'Bad', sort: 'bogus' }), /sort/);
  assert.throws(() => himalayasFilters({ name: 'Bad', worldwide: 'yes' }), /worldwide/);
  assert.throws(() => himalayasFilters({ name: 'Bad', q: 'AI\nEngineer' }), /q/);
  assert.throws(() => himalayasFilters({ name: 'Bad', seniority: ['Senior', ''] }), /seniority/);
});

await check('buildHimalayasSearchUrl builds pinned search URL and omits page=1', () => {
  const filters = himalayasFilters({ name: 'Test', q: 'rust', worldwide: true, sort: 'recent' });
  const page1 = new URL(buildHimalayasSearchUrl(filters, 1));
  assert.equal(page1.origin, 'https://himalayas.app');
  assert.equal(page1.pathname, '/jobs/api/search');
  assert.equal(page1.searchParams.get('q'), 'rust');
  assert.equal(page1.searchParams.get('worldwide'), 'true');
  assert.equal(page1.searchParams.get('sort'), 'recent');
  assert.equal(page1.searchParams.get('page'), null);

  const page2 = new URL(buildHimalayasSearchUrl(filters, 2));
  assert.equal(page2.searchParams.get('page'), '2');
});

await check('detect() returns /jobs/api/search URL when search filters are present', () => {
  const hit = himalayas.detect({ name: 'Himalayas', provider: 'himalayas', q: 'engineer', country: 'US' });
  assert.equal(hit?.url, 'https://himalayas.app/jobs/api/search?q=engineer&country=US');
});

await check('detect() falls back to FEED_URL on malformed filter instead of throwing', () => {
  const hit = himalayas.detect({ name: 'Himalayas', provider: 'himalayas', sort: 'invalid' });
  assert.equal(hit?.url, 'https://himalayas.app/jobs/api?limit=20');
});

await check('fetch() walks /jobs/api/search pages until empty and deduplicates shifted jobs', async () => {
  const calls = [];
  const delays = [];
  const jobs = await himalayas.fetch(
    { name: 'Himalayas Search', provider: 'himalayas', q: 'engineer', worldwide: true, sort: 'recent' },
    {
      sleep: async (ms) => { delays.push(ms); },
      fetchJson: async (url, options) => {
        calls.push({ url: new URL(url), options });
        if (calls.length === 1) return { jobs: [job(1), job(2)], offset: 0, limit: 20, totalCount: 3 };
        if (calls.length === 2) return { jobs: [job(2), job(3)], offset: 20, limit: 20, totalCount: 3 };
        return { jobs: [], offset: 40, limit: 20, totalCount: 3 };
      },
    },
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(delays, [200, 200]);
  assert.deepEqual(jobs.map(j => j.title), ['Engineer 1', 'Engineer 2', 'Engineer 3']);
  assert.equal(jobs.truncated, undefined);
  assert.equal(calls[0].url.pathname, '/jobs/api/search');
  assert.equal(calls[0].url.searchParams.get('page'), null);
  assert.equal(calls[1].url.searchParams.get('page'), '2');
  assert.equal(calls[2].url.searchParams.get('page'), '3');
  assert.equal(calls[0].options.redirect, 'error');
});

await check('fetch() reports an entry max_pages as a partial read (entry-limit) when the search has more results', async () => {
  const originalError = console.error;
  const warnings = [];
  console.error = (msg) => { warnings.push(msg); };
  try {
    let calls = 0;
    const jobs = await himalayas.fetch(
      { name: 'Himalayas Capped', provider: 'himalayas', q: 'engineer', max_pages: 2 },
      {
        sleep: async () => {},
        fetchJson: async () => {
          calls++;
          return { jobs: [job(calls)], offset: (calls - 1) * 20, limit: 20, totalCount: 100 };
        },
      },
    );
    assert.equal(calls, 2);
    assert.equal(jobs.length, 2);
    assert.deepEqual(jobs.truncated, { fetched: 2, reason: 'entry-limit' });
    assert.equal(warnings.length, 1);
  } finally {
    console.error = originalError;
  }
});

await check('fetch() still reports an entry max_pages even when totalCount <= offset + limit (a cached estimate is no proof of the end)', async () => {
  const originalError = console.error;
  const warnings = [];
  console.error = (...args) => warnings.push(args.join(' '));
  try {
    const jobs = await himalayas.fetch(
      { name: 'Himalayas Exact', provider: 'himalayas', q: 'engineer', max_pages: 1 },
      {
        sleep: async () => {},
        fetchJson: async () => ({ jobs: [job(1)], offset: 0, limit: 20, totalCount: 1 }),
      },
    );
    assert.equal(jobs.length, 1);
    assert.deepEqual(jobs.truncated, { fetched: 1, reason: 'entry-limit' });
    assert.equal(warnings.length, 1);
  } finally {
    console.error = originalError;
  }
});

await check('fetch() surfaces HTTP 400 JSON errors from /jobs/api/search cleanly', async () => {
  const err = Object.assign(new Error('HTTP 400'), { status: 400, body: JSON.stringify({ ok: false, errors: 'Invalid country' }) });
  await assert.rejects(
    himalayas.fetch(
      { name: 'Himalayas Bad Country', provider: 'himalayas', country: 'notacountry' },
      { fetchJson: async () => { throw err; } },
    ),
    /Himalayas rejected the request \(HTTP 400\): Invalid country/,
  );
});

await check('fetch() respects probe maxPages without retrying or marking truncated', async () => {
  let calls = 0;
  const jobs = await himalayas.fetch(
    { name: 'Himalayas Probe', provider: 'himalayas', q: 'engineer' },
    {
      maxPages: 1,
      fetchJson: async () => { calls++; return { jobs: [job(1)], offset: 0, limit: 20, totalCount: 100 }; },
    },
  );
  assert.equal(calls, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs.truncated, undefined);
});

if (results().failed) process.exitCode = 1;
