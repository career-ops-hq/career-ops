// tests/websearch-cache.test.mjs — portals.yml `search_queries_cache` shares one
// WebSearch run per query between users who point at the same cache file.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, chownSync, statSync, existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import { validatePortalsConfig } from '../validate-portals.mjs';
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
  const first = provider({ cache });
  const second = provider({ cache });
  const a = await first.fetch(target());
  const b = await second.fetch(target());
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

test('a cache hit applies the company filter before the result cap', async () => {
  const items = Array.from({ length: 25 }, (_, n) => ({ title: `t${n}`, url: `https://jobs.lever.co/other/${n}`, company: 'Other' }));
  items.push({ title: 'Late', url: 'https://jobs.lever.co/acme/9', company: 'Acme' });
  const run = async () => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(items) });
  await provider({ cache, run }).fetch(target());
  const hits = await provider({ cache, companyMatches: (name) => name === 'Acme' }).fetch(target());
  assert.equal(calls, 0);
  assert.deepEqual(hits.map((job) => job.title), ['Late']);
});

test('a cache file whose entries is a list is replaced, not kept', async () => {
  await provider({ cache }).fetch(target());
  writeFileSync(cache.file, '{"entries": []}');
  await provider({ cache }).fetch(target());
  await provider({ cache }).fetch(target());
  assert.equal(calls, 2);
});

test('an entry with a missing, unreadable, or future timestamp is not reused', async () => {
  await provider({ cache }).fetch(target());
  for (const fetchedAt of [undefined, 'soon', { toString: 0 }, new Date(Date.now() + 3600_000).toISOString()]) {
    const c = JSON.parse(readFileSync(cache.file, 'utf-8'));
    for (const k of Object.keys(c.entries)) c.entries[k].fetched_at = fetchedAt;
    writeFileSync(cache.file, JSON.stringify(c));
    const before = calls;
    await provider({ cache }).fetch(target());
    assert.equal(calls, before + 1, JSON.stringify(fetchedAt));
    assert.equal(typeof Object.values(JSON.parse(readFileSync(cache.file, 'utf-8')).entries)[0].fetched_at, 'string');
  }
});

test('a link planted at a guessable temporary name is not written through', async (t) => {
  const outside = join(base, 'outside.txt');
  writeFileSync(outside, 'keep me');
  mkdirSync(join(base, 'shared'), { recursive: true });
  try {
    symlinkSync(outside, `${cache.file}.${process.pid}.tmp`);
  } catch (error) {
    if (['EACCES', 'EPERM', 'ENOSYS', 'UNKNOWN'].includes(error.code)) return t.skip(`symlinks unavailable: ${error.code}`);
    throw error;
  }
  await provider({ cache }).fetch(target());
  assert.equal(readFileSync(outside, 'utf-8'), 'keep me');
});

test('a read-only provider reuses the cache and never writes it', async () => {
  await provider({ cache, writeCache: false }).fetch(target());
  assert.equal(existsSync(cache.file), false);
  await provider({ cache }).fetch(target());
  await provider({ cache, writeCache: false }).fetch(target());
  assert.equal(calls, 2);
});

test('scan resolves a relative cache file against the data root and a dry run leaves it unwritten', { skip: process.platform === 'win32' && 'the fake claude is a shebang script' }, () => {
  const root = join(base, 'root');
  const cwd = join(base, 'cwd');
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(cwd);
  writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n\n');
  writeFileSync(join(root, 'portals.yml'), `title_filter:
  positive:
    - "Platform"
search_queries_cache:
  file: data/cache/search.json
search_queries:
  - name: Lever Platform
    query: 'site:jobs.lever.co "Platform"'
    enabled: true
`);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase().startsWith('CAREER_OPS_')) delete env[k];
  const scan = (...args) => execFileSync(NODE, [join(ROOT, 'scan.mjs'), '--search-queries', ...args], {
    cwd,
    env: { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_PORTALS: join(root, 'portals.yml'),
      CAREER_OPS_CLAUDE_BIN: join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs') },
    stdio: 'pipe', timeout: 60_000,
  });
  const file = join(root, 'data', 'cache', 'search.json');
  scan('--dry-run');
  assert.equal(existsSync(file), false);
  scan();
  assert.equal(existsSync(file), true);
  assert.equal(existsSync(join(cwd, 'data', 'cache', 'search.json')), false);
});

test('validate-portals checks the shape of search_queries_cache', async () => {
  const errorsFor = async (block) => (await validatePortalsConfig({ search_queries_cache: block })).errors
    .filter((e) => e.path.startsWith('search_queries_cache')).map((e) => e.path);
  assert.deepEqual(await errorsFor(undefined), []);
  assert.deepEqual(await errorsFor({ file: '/shared/search.json', ttl_hours: 20 }), []);
  assert.deepEqual(await errorsFor('/shared/search.json'), ['search_queries_cache']);
  assert.deepEqual(await errorsFor({ file: 42, ttl_hours: -1 }), ['search_queries_cache.file', 'search_queries_cache.ttl_hours']);
  assert.deepEqual(await errorsFor({ file: ' ' }), ['search_queries_cache.file']);
  assert.deepEqual(await errorsFor({ file: 'a.json', ttl: 5 }), ['search_queries_cache.ttl']);
});

test('a failed cache replacement leaves no temporary file', async () => {
  mkdirSync(cache.file, { recursive: true });
  const jobs = await provider({ cache }).fetch(target());
  assert.equal(jobs.length, 2);
  assert.deepEqual(readdirSync(join(base, 'shared')), ['search.json']);
});

test('the cache mode does not follow the writer umask', { skip: process.platform === 'win32' }, async () => {
  const umask = process.umask(0o077);
  try {
    await provider({ cache }).fetch(target());
    assert.equal(statSync(cache.file).mode & 0o777, 0o644);
    chmodSync(cache.file, 0o660);
    await provider({ cache }).fetch(target('site:jobs.lever.co "Chef"'));
    assert.equal(statSync(cache.file).mode & 0o777, 0o660);
  } finally {
    process.umask(umask);
  }
});

test('a replaced cache keeps its group', async (t) => {
  const group = process.getgroups?.().find((g) => g !== process.getegid());
  if (group === undefined) return t.skip('the test user is in one group only');
  await provider({ cache }).fetch(target());
  try {
    chownSync(cache.file, -1, group);
  } catch (err) {
    if (err.code === 'EPERM') return t.skip('cannot give a file to a second group');
    throw err;
  }
  chmodSync(cache.file, 0o660);
  await provider({ cache }).fetch(target('site:jobs.lever.co "Chef"'));
  const { gid, mode } = statSync(cache.file);
  assert.deepEqual([gid, mode & 0o777], [group, 0o660]);
});

test('a cache whose group cannot be kept is left as it was', async (t) => {
  await provider({ cache }).fetch(target());
  const before = readFileSync(cache.file, 'utf-8');
  const real = { fstat: fs.fstatSync, fchown: fs.fchownSync };
  t.after(() => { fs.fstatSync = real.fstat; fs.fchownSync = real.fchown; syncBuiltinESMExports(); });
  fs.fstatSync = (...args) => Object.assign(real.fstat(...args), { gid: -1 });
  fs.fchownSync = () => { throw Object.assign(new Error('operation not permitted, fchown'), { code: 'EPERM' }); };
  syncBuiltinESMExports();
  await provider({ cache }).fetch(target('site:jobs.lever.co "Chef"'));
  assert.equal(readFileSync(cache.file, 'utf-8'), before);
});

test('the cache mode is set on the open file, never by path', () => {
  const src = readFileSync(new URL('../lib/websearch-queries.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bchmodSync\(/);
  assert.match(src, /fchmodSync\(fd, /);
  // Until then no other account may read the staged file.
  assert.match(src, /openSync\(tmp, 'wx', 0o600\)/);
});
