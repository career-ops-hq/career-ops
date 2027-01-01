import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveOrigin } from '../providers/dvinci.mjs';

const FEED = 'https://acme.dvinci-hr.com/jobPublication/list.json';
const CAREERS = 'https://acme.dvinci-hr.com/de/jobs';

test('resolveOrigin falls back to careers_url when api is malformed, blank or another host', () => {
  assert.equal(resolveOrigin({ name: 'Acme', api: 'not a url', careers_url: CAREERS }), 'https://acme.dvinci-hr.com');
  assert.equal(resolveOrigin({ name: 'Acme', api: '   ', careers_url: CAREERS }), 'https://acme.dvinci-hr.com');
  assert.equal(resolveOrigin({ name: 'Acme', api: 'https://example.com/jobs', careers_url: CAREERS }), 'https://acme.dvinci-hr.com');
  assert.equal(resolveOrigin({ name: 'Acme', api: 'http://acme.dvinci-hr.com/', careers_url: CAREERS }), 'https://acme.dvinci-hr.com');
});

test('a valid api still takes precedence over careers_url', () => {
  assert.equal(resolveOrigin({ name: 'Acme', api: 'https://other.dvinci-hr.com/', careers_url: CAREERS }), 'https://other.dvinci-hr.com');
});

test('detect reads a branded careers_url when provider: dvinci and api is unusable', () => {
  const hit = provider.detect({ name: 'ExampleCo', provider: 'dvinci', api: 'not a url', careers_url: 'https://jobs.exampleco.example/de/jobs' });
  assert.deepEqual(hit, { url: 'https://jobs.exampleco.example/jobPublication/list.json' });
});

test('both invalid still returns null', () => {
  assert.equal(resolveOrigin({ name: 'X', api: 'https://example.com', careers_url: 'https://evil.example/x' }), null);
  assert.equal(provider.detect({ name: 'X', api: 'not a url', careers_url: 'http://acme.dvinci-hr.com/' }), null);
});

test('fetch requests the careers_url tenant feed when api is unusable', async () => {
  const calls = [];
  const jobs = await provider.fetch({ name: 'Acme', api: 'https://example.com/jobs', careers_url: 'https://acme.dvinci-hr.com/' }, {
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return []; },
  });
  assert.deepEqual(calls.map((c) => c.url), [FEED]);
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(jobs, []);
});
