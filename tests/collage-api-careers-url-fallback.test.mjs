import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/collage.mjs';

const API = 'https://api.collage.co/v1/positions/exampleco';
const CAREERS = 'https://secure.collage.co/jobs/exampleco';

test('detect falls back to careers_url when api is malformed or another host', () => {
  assert.deepEqual(provider.detect({ name: 'X', api: 'not a url', careers_url: CAREERS }), { url: API });
  assert.deepEqual(provider.detect({ name: 'X', api: 'https://evil.example/v1/positions/acme', careers_url: CAREERS }), { url: API });
  assert.deepEqual(provider.detect({ name: 'X', api: 'http://api.collage.co/v1/positions/acme', careers_url: CAREERS }), { url: API });
  assert.deepEqual(provider.detect({ name: 'X', api: 'https://api.collage.co/v1/positions', careers_url: CAREERS }), { url: API });
});

test('a valid api still takes precedence over careers_url', () => {
  assert.deepEqual(provider.detect({ name: 'X', api: 'https://api.collage.co/v1/positions/other', careers_url: CAREERS }), { url: 'https://api.collage.co/v1/positions/other' });
});

test('both invalid still returns null and fetch rejects before any request', async () => {
  assert.equal(provider.detect({ name: 'X', api: 'https://evil.example/v1/positions/acme', careers_url: 'https://evil.example/jobs/acme' }), null);
  let n = 0;
  await assert.rejects(provider.fetch({ name: 'X', api: 'not a url', careers_url: 'https://evil.example/jobs/acme' }, {
    fetchJson: async () => { n += 1; return { positions: [] }; },
  }), /collage:/);
  assert.equal(n, 0);
});

test('fetch queries the careers_url tenant API when api is unusable', async () => {
  const calls = [];
  const jobs = await provider.fetch({ name: 'X', api: 'https://evil.example/v1/positions/acme', careers_url: CAREERS }, {
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return { positions: [] }; },
  });
  assert.deepEqual(calls.map((c) => c.url), [API]);
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(jobs, []);
});
