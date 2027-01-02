import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import provider from '../providers/ashby.mjs';
import { loadProviders, resolveProvider } from '../providers/_registry.mjs';

const DERIVED_ACME = 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true';
const providers = await loadProviders(fileURLToPath(new URL('../providers', import.meta.url)));

test('detect falls back to careers_url when api is malformed', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: 'https://jobs.ashbyhq.com/acme' }), { url: DERIVED_ACME });
});

test('detect falls back to careers_url when api is not an Ashby api host', () => {
  assert.deepEqual(
    provider.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://jobs.ashbyhq.com/acme' }),
    { url: DERIVED_ACME },
  );
  assert.deepEqual(
    provider.detect({ api: 'https://jobs.ashbyhq.com/other', careers_url: 'https://jobs.ashbyhq.com/acme' }),
    { url: DERIVED_ACME },
  );
});

test('a valid Ashby api still wins over careers_url', () => {
  const api = 'https://api.ashbyhq.com/posting-api/job-board/other?includeCompensation=true';
  assert.deepEqual(provider.detect({ api, careers_url: 'https://jobs.ashbyhq.com/acme' }), { url: api });
});

test('no valid candidate still returns null', () => {
  assert.equal(provider.detect({ api: 'https://example.com/jobs', careers_url: 'https://example.com/careers' }), null);
  assert.equal(provider.detect({}), null);
});

test('provider selection prefers a recognized explicit API over another provider careers_url', () => {
  const cases = [
    {
      api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
      careers_url: 'https://jobs.ashbyhq.com/acme',
      expected: 'greenhouse',
    },
    {
      api: 'https://api.lever.co/v0/postings/acme',
      careers_url: 'https://jobs.ashbyhq.com/acme',
      expected: 'lever',
    },
    {
      api: 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true',
      careers_url: 'https://job-boards.greenhouse.io/acme',
      expected: 'ashby',
    },
  ];
  for (const { expected, ...entry } of cases) {
    assert.equal(resolveProvider({ name: 'Acme', ...entry }, providers)?.provider?.id, expected);
  }
});

test('provider selection keeps the Ashby careers_url fallback when no provider claims api', () => {
  const entry = {
    name: 'Acme',
    api: 'https://example.com/jobs',
    careers_url: 'https://jobs.ashbyhq.com/acme',
  };
  const resolved = resolveProvider(entry, providers);
  assert.equal(resolved?.provider?.id, 'ashby');
  assert.deepEqual(resolved.provider.detect(entry), { url: DERIVED_ACME });
});

test('fetch uses the recognized api when careers_url belongs to another provider', async () => {
  const ataraEntry = {
    name: 'Acme',
    api: 'https://www.atarashift.com/jobs',
    careers_url: 'https://acme.zohorecruit.com/jobs/Careers',
  };
  const atara = resolveProvider(ataraEntry, providers);
  assert.equal(atara?.provider?.id, 'atarashift');
  const ataraCalls = [];
  const ataraJobs = await atara.provider.fetch(ataraEntry, {
    maxPages: 1,
    fetchText: async (url, opts) => { ataraCalls.push({ url, opts }); return '<html><body></body></html>'; },
  });
  assert.deepEqual(ataraJobs, []);
  assert.equal(ataraCalls.length, 1);
  assert.ok(ataraCalls[0].url.startsWith('https://www.atarashift.com/jobs?page=1'), ataraCalls[0].url);
  assert.equal(ataraCalls[0].opts?.redirect, 'error');

  const zohoEntry = {
    name: 'Acme',
    api: 'https://acme.zohorecruit.com/jobs/Careers',
    careers_url: 'https://www.atarashift.com/jobs',
  };
  const zoho = resolveProvider(zohoEntry, providers);
  assert.equal(zoho?.provider?.id, 'zoho-recruit');
  const zohoCalls = [];
  const zohoJobs = await zoho.provider.fetch(zohoEntry, {
    fetchText: async (url, opts) => { zohoCalls.push({ url, opts }); return '<input id=jobs value="[]">'; },
  });
  assert.deepEqual(zohoJobs, []);
  assert.equal(zohoCalls.length, 1);
  assert.equal(zohoCalls[0].url, 'https://acme.zohorecruit.com/jobs/Careers');
  assert.equal(zohoCalls[0].opts?.redirect, 'error');
});

test('an api-only hit is re-checked against the full entry: a conflicting careers_url stays skipped', () => {
  const entry = {
    name: 'Acme',
    api: 'https://acme.varbi.com/en/',
    careers_url: 'https://beta.varbi.com/en/',
  };
  assert.equal(providers.get('varbi').detect(entry), null, 'varbi rejects two different tenants');
  assert.equal(resolveProvider(entry, providers), null, 'the conflicting entry is not claimed through the api pass');
  assert.equal(resolveProvider({ name: 'Acme', api: 'https://acme.varbi.com/en/' }, providers)?.provider?.id, 'varbi');
});

test('AtaraShift and Zoho Recruit still resolve on their own api when both URLs are theirs', () => {
  const ataraEntry = {
    name: 'Acme',
    api: 'https://www.atarashift.com/jobs/one',
    careers_url: 'https://atarashift.com/jobs/two',
  };
  const atara = resolveProvider(ataraEntry, providers);
  assert.equal(atara?.provider?.id, 'atarashift');
  assert.deepEqual(atara.provider.detect(ataraEntry), { url: 'https://www.atarashift.com/jobs/one' });

  const zohoEntry = {
    name: 'Acme',
    api: 'https://acme.zohorecruit.com/jobs/Careers',
    careers_url: 'https://beta.zohorecruit.eu/jobs/Careers',
  };
  const zoho = resolveProvider(zohoEntry, providers);
  assert.equal(zoho?.provider?.id, 'zoho-recruit');
  assert.deepEqual(zoho.provider.detect(zohoEntry), { url: 'https://acme.zohorecruit.com/jobs/Careers' });
});
