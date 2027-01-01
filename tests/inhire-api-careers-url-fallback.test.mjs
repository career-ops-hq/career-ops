// tests/inhire-api-careers-url-fallback.test.mjs — a malformed, non-string or
// foreign `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import inhire, { resolveInhireTenant } from '../providers/inhire.mjs';

const CAREERS = 'https://acme.inhire.app/vagas';

test('detect falls back to careers_url when api is foreign, malformed, non-string, non-https or a vendor host', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    ['https://acme.inhire.app'],
    { url: 'https://acme.inhire.app' },
    'http://acme.inhire.app',
    'https://api.inhire.app/job-posts/public/pages',
    'https://www.inhire.app',
  ]) {
    assert.deepEqual(
      inhire.detect({ name: 'Acme', api, careers_url: CAREERS }),
      { url: 'https://acme.inhire.app' },
      `api=${JSON.stringify(api)}`,
    );
  }
});

test('a valid api still wins over careers_url', () => {
  assert.equal(resolveInhireTenant({ api: 'https://other.inhire.app', careers_url: CAREERS }), 'other');
});

test('no valid candidate still returns null', () => {
  assert.equal(resolveInhireTenant({ api: 'https://example.com/x', careers_url: 'https://example.com/y' }), null);
  assert.equal(inhire.detect({ api: 'https://example.com/x' }), null);
});

test('fetch requests the careers_url tenant when api is foreign', async () => {
  let headers = null;
  const ctx = {
    fetchJson: async (_url, opts) => {
      headers = opts?.headers;
      return { tenantName: 'Acme', jobsPage: [] };
    },
  };
  const jobs = await inhire.fetch({ name: 'Acme', api: 'https://example.com/careers', careers_url: CAREERS }, ctx);
  assert.equal(headers?.['X-Tenant'], 'acme');
  assert.equal(jobs.length, 0);
});
