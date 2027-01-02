import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveTenant } from '../providers/inrecruiting.mjs';

const CAREER = 'https://acme.intervieweb.it/it/career';

test('detect() reads careers_url when api is not an intervieweb tenant', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    'http://acme.intervieweb.it/it/career',
    'https://www.intervieweb.it/',
    'https://inrecruiting.intervieweb.it/acme/it/career',
  ]) {
    assert.deepEqual(provider.detect({ name: 'Acme', api, careers_url: CAREER }), { url: CAREER }, api);
  }
});

test('a valid tenant api still wins over careers_url', () => {
  assert.deepEqual(
    provider.detect({ name: 'Acme', api: 'https://other.intervieweb.it/en/career', careers_url: CAREER }),
    { url: 'https://other.intervieweb.it/en/career' },
  );
});

test('resolveTenant() still returns null when neither candidate is a tenant', () => {
  assert.equal(resolveTenant({ api: 'https://example.com/jobs', careers_url: 'https://acme.intervieweb.it.evil.example/it/career' }), null);
  assert.equal(resolveTenant({ api: 42, careers_url: '' }), null);
  assert.equal(resolveTenant(null), null);
});

test('fetch() reads the careers_url tenant when api is a foreign URL', async () => {
  const calls = [];
  const ctx = {
    sleep: async () => {},
    async fetchText(url, opts) {
      calls.push({ url, opts });
      return '<input type="hidden" id="url-for-announces" value="https://acme.intervieweb.it/app.php?opmode=guest&amp;module=newcareer">';
    },
  };
  const jobs = await provider.fetch(
    { name: 'Acme', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: CAREER },
    ctx,
  );
  assert.deepEqual(jobs, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, CAREER);
});
