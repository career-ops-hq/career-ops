import { test } from 'node:test';
import assert from 'node:assert/strict';
import candidateportal, { resolveTenant } from '../providers/candidateportal.mjs';

const API = 'https://api.uhigher.com/api/v1';
const LANDING = (tenant) => `${API}/companies/context/company_landing_page/${tenant}`;

test('detect() reads careers_url when api is not a uhigher tenant', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    'http://acme.uhigher.com/en/jobs',
    'https://www.uhigher.com/',
    'ftp://acme.uhigher.com/en/jobs',
  ]) {
    assert.deepEqual(
      candidateportal.detect({ name: 'Acme', api, careers_url: 'https://acme.uhigher.com/en/jobs' }),
      { url: LANDING('acme') },
      api,
    );
  }
});

test('a valid uhigher api still wins over careers_url', () => {
  assert.deepEqual(
    candidateportal.detect({ name: 'Acme', api: 'https://other.uhigher.com/x', careers_url: 'https://acme.uhigher.com/en/jobs' }),
    { url: LANDING('other') },
  );
});

test('resolveTenant() still returns null when neither candidate is a tenant', () => {
  assert.equal(resolveTenant({ api: 'https://example.com/jobs', careers_url: 'https://acme.uhigher.com.evil.example/' }), null);
  assert.equal(resolveTenant({ api: 42, careers_url: '' }), null);
  assert.equal(resolveTenant(null), null);
});

test('fetch() reads the careers_url tenant when api is a foreign URL', async () => {
  const calls = [];
  const ctx = {
    sleep: async () => {},
    async fetchJson(url, opts) {
      calls.push({ url, opts });
      if (url === LANDING('acme')) return { data: [{ id: 7, name: 'Acme Retail' }] };
      if (url.startsWith(`${API}/jobs_and_alternative_jobs?`)) return { data: [], total: 0 };
      throw new Error(`unexpected request: ${url}`);
    },
    async fetchText() { throw new Error('fetchText must not be called'); },
  };
  const jobs = await candidateportal.fetch(
    { name: 'Acme', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://acme.uhigher.com/en/jobs' },
    ctx,
  );
  assert.deepEqual(jobs, []);
  assert.equal(calls[0].url, LANDING('acme'));
});
