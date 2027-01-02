// tests/providers/verismo-origin-fallback.test.mjs — api/careers_url fallback in resolveOrigin.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import verismo, { resolveOrigin } from '../../providers/verismo.mjs';

const CAREERS = 'https://acme.verismo.hr/jobs';
const PAGE = '<html><body class="ucListAds"><table></table></body></html>';

test('resolveOrigin falls through to careers_url when api is malformed or not a tenant', () => {
  for (const api of ['not a url', 'http://acme.verismo.hr/jobs', 'https://evil.example/acme.verismo.hr', 'https://www.verismo.hr/', 'https://a.b.verismo.hr/', '']) {
    assert.equal(resolveOrigin({ api, careers_url: CAREERS }), 'https://acme.verismo.hr', api);
    assert.deepEqual(verismo.detect({ name: 'Acme', api, careers_url: CAREERS }), { url: 'https://acme.verismo.hr/jobs' }, api);
  }
});

test('a valid api still wins and entries with no usable candidate stay null', () => {
  assert.equal(resolveOrigin({ api: 'https://other.verismo.hr/x', careers_url: CAREERS }), 'https://other.verismo.hr');
  assert.equal(resolveOrigin({ api: 'https://evil.example', careers_url: 'not a url' }), null);
});

test('fetch() reads the careers_url tenant when api is another host', async () => {
  const calls = [];
  const ctx = { fetchText: async (url, opts) => { calls.push({ url, opts }); return PAGE; } };
  const jobs = await verismo.fetch({ name: 'Acme', api: 'https://evil.example/jobs', careers_url: CAREERS }, ctx);
  assert.deepEqual(jobs, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://acme.verismo.hr/jobs');
  assert.equal(calls[0].opts.redirect, 'error');
});
