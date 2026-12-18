// tests/websearch-cache.test.mjs — portals.yml `search_queries_cache` shares one
// WebSearch run per query between users who point at the same cache file.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from './helpers.mjs';
import { makeWebsearchProvider, searchQueryTargets } from '../lib/websearch-queries.mjs';

const ANSWER = JSON.stringify({
  type: 'result', subtype: 'success', is_error: false,
  result: '[{"title":"BSA","url":"https://jobs.lever.co/acme/1","company":"Acme"},{"title":"Chef","url":"https://jobs.lever.co/acme/2","company":"Acme"}]',
});

let base, cache, calls;
const target = (q = 'site:jobs.lever.co "BSA"') => searchQueryTargets({ search_queries: [{ name: 'q', query: q, enabled: true }] })[0];
const provider = (extra = {}) => makeWebsearchProvider({
  run: async () => { calls++; return ANSWER; }, log: () => {}, ...extra,
});

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'ws-cache-')));
  cache = { file: join(base, 'shared', 'search.json'), ttl_hours: 20 };
  calls = 0;
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test('two users on one cache file cause one provider call and both get the results', async () => {
  const aj = provider({ cache });
  const jason = provider({ cache });
  const a = await aj.fetch(target());
  const b = await jason.fetch(target());
  assert.equal(calls, 1);
  assert.equal(a.length, 2);
  assert.deepEqual(b, a);
});

test('each user filters the shared results with their own skipUrl', async () => {
  await provider({ cache }).fetch(target());
  const strict = await provider({ cache, skipUrl: (u) => u.endsWith('/2') }).fetch(target());
  assert.equal(calls, 1);
  assert.deepEqual(strict.map((j) => j.title), ['BSA']);
});

test('an expired entry runs the search again', async () => {
  await provider({ cache }).fetch(target());
  const c = JSON.parse(readFileSync(cache.file, 'utf-8'));
  for (const k of Object.keys(c.entries)) c.entries[k].fetched_at = new Date(Date.now() - 21 * 3600_000).toISOString();
  writeFileSync(cache.file, JSON.stringify(c));
  await provider({ cache }).fetch(target());
  assert.equal(calls, 2);
});

test('a different query is a separate entry in the same file', async () => {
  await provider({ cache }).fetch(target('one'));
  await provider({ cache }).fetch(target('two'));
  await provider({ cache }).fetch(target('one'));
  assert.equal(calls, 2);
});

test('a failed run is never cached', async () => {
  const bad = makeWebsearchProvider({ run: async () => { calls++; return 'oops'; }, log: () => {}, cache });
  await assert.rejects(() => bad.fetch(target()));
  await provider({ cache }).fetch(target());
  assert.equal(calls, 2);
});

test('without the cache key every fetch runs the search', async () => {
  await provider().fetch(target());
  await provider().fetch(target());
  assert.equal(calls, 2);
});

test('a corrupt cache file is a miss, not an error', async () => {
  await provider({ cache }).fetch(target());
  writeFileSync(cache.file, '{not json');
  const r = await provider({ cache }).fetch(target());
  assert.equal(r.length, 2);
  assert.equal(calls, 2);
});

test('a cache hit is filtered by the reader\'s own --company match', async () => {
  await provider({ cache }).fetch(target());
  const only = provider({ cache, companyMatches: (n) => n === 'Other Co' });
  const jobs = await only.fetch(target());
  assert.equal(calls, 1);
  assert.equal(jobs.length, 0);
});
