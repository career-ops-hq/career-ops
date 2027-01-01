import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/workstream.mjs';

const HEX = 'abcd1234';
const BASE = `https://www.workstream.us/j/${HEX}/acme-cafe`;

test('detect falls back to careers_url when api is malformed', () => {
  const hit = provider.detect({ name: 'Acme', api: 'not a url', careers_url: BASE });
  assert.deepEqual(hit, { url: BASE });
});

test('detect falls back to careers_url when api is another host, http or not a board path', () => {
  assert.deepEqual(provider.detect({ name: 'Acme', api: 'https://example.com/j/abcd1234/acme', careers_url: BASE }), { url: BASE });
  assert.deepEqual(provider.detect({ name: 'Acme', api: 'http://www.workstream.us/j/abcd1234/acme', careers_url: BASE }), { url: BASE });
  assert.deepEqual(provider.detect({ name: 'Acme', api: 'https://www.workstream.us/pricing', careers_url: BASE }), { url: BASE });
});

test('a valid api still takes precedence over careers_url', () => {
  const hit = provider.detect({ name: 'Acme', api: `https://www.workstream.us/j/${HEX}/other-cafe/positions?page=2`, careers_url: BASE });
  assert.deepEqual(hit, { url: `https://www.workstream.us/j/${HEX}/other-cafe` });
});

test('both invalid still returns null', () => {
  assert.equal(provider.detect({ name: 'Acme', api: 'not a url', careers_url: 'https://example.com/jobs' }), null);
});

test('fetch reads the careers_url board when api is unusable', async () => {
  const urls = [];
  const html = `<html><script>var totalPages = 1;</script><div class="position-card"><a href="${BASE}/springfield-1/role-1-00000001">Barista</a><div class="position-address">1 Main St</div></div></html>`;
  const jobs = await provider.fetch({ name: 'Acme', api: 'https://example.com/jobs', careers_url: BASE }, {
    sleep: async () => {},
    fetchText: async (url) => { urls.push(url); return html; },
  });
  assert.deepEqual(urls, [`${BASE}/positions`]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, `${BASE}/springfield-1/role-1-00000001`);
});
