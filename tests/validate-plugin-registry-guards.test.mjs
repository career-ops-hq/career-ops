// tests/validate-plugin-registry-guards.test.mjs — regression guards for
// validate-plugin-registry.mjs: strict CLI flag/positional rejection,
// path-traversal and malformed-payload rejection in GitHub freshness lookups,
// and array/traversal rejection in validateRegistry().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchLatestRelease, fetchPinPosition, validateRegistry } from '../validate-plugin-registry.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'validate-plugin-registry.mjs');
const VALID_SHA_A = 'a'.repeat(40);
const VALID_SHA_B = 'b'.repeat(40);

function makeTempRegistry(files) {
  const dir = mkdtempSync(join(tmpdir(), 'co-reg-guards-'));
  const regDir = join(dir, 'plugins-registry');
  mkdirSync(regDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(regDir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}

function stubFetch(routes) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url) => {
      calls.push(url);
      const hit = Object.entries(routes).find(([frag]) => url.includes(frag));
      if (!hit) throw new Error(`unexpected request: ${url}`);
      const { status, body, url: resUrl } = hit[1];
      return {
        status,
        url: resUrl,
        ok: status >= 200 && status < 300,
        statusText: `status ${status}`,
        json: async () => body,
      };
    },
  };
}

test('CLI rejects unrecognized flags and unexpected positional arguments', () => {
  for (const args of [['--depp'], ['--check-stlae'], ['--deep=false'], ['-x'], ['bogus'], ['bogus', '--help']]) {
    const res = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: tmpdir(),
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(res.status, 1, `expected exit 1 for ${JSON.stringify(args)}, got ${res.status}`);
    assert.doesNotMatch(res.stdout, /plugin registry is valid/, `${JSON.stringify(args)} must fail fast`);
  }
});

test('validateRegistry rejects JSON arrays and path-traversing GitHub repo URLs', () => {
  const dir = makeTempRegistry({
    'arr.json': '[]',
    'trav.json': {
      name: 'career-ops-plugin-trav',
      id: 'trav',
      repo: 'https://github.com/owner/..',
      author: 'someone',
      hooks: ['ingest'],
      description: 'bad repo',
      requiredEnv: [],
      allowedHosts: [],
      license: 'MIT',
      version: '0.1.0',
      sha: VALID_SHA_A,
    },
  });
  try {
    const problems = validateRegistry(dir);
    assert.ok(problems.some(p => p.includes('arr.json: not a JSON object')), JSON.stringify(problems));
    assert.ok(problems.some(p => p.includes('trav') && p.includes('repo must be')), JSON.stringify(problems));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchLatestRelease rejects dot/traversal repo segments before hitting the network', async () => {
  for (const bad of [
    'https://github.com/owner/..',
    'https://github.com/./repo',
    'https://github.com/owner/.git',
    'https://github.com/owner/..git',
  ]) {
    const t = stubFetch({});
    await assert.rejects(() => fetchLatestRelease(bad, { fetchImpl: t.fetchImpl }), /unparseable repo URL/);
    assert.equal(t.calls.length, 0);
  }
});

test('fetchLatestRelease rejects malformed JSON null/array, unsafe tags, invalid commit SHAs, and off-origin redirects', async () => {
  // HTTP 200 JSON null must fail rather than pretending to be a 404.
  const tNull = stubFetch({ '/releases/latest': { status: 200, body: null } });
  await assert.rejects(() => fetchLatestRelease('https://github.com/o/r', { fetchImpl: tNull.fetchImpl }), /malformed JSON/);
  assert.equal(tNull.calls.length, 1);

  // Path-traversal or lone-surrogate tag names must throw cleanly before /commits/.
  for (const tag of ['..', '.', 'v1\uD800']) {
    const tTag = stubFetch({ '/releases/latest': { status: 200, body: { tag_name: tag } } });
    await assert.rejects(() => fetchLatestRelease('https://github.com/o/r', { fetchImpl: tTag.fetchImpl }), /tag_name/);
    assert.equal(tTag.calls.length, 1);
  }

  // Non-hex commit SHA is rejected.
  const tSha = stubFetch({
    '/releases/latest': { status: 200, body: { tag_name: 'v1.0.0' } },
    '/commits/': { status: 200, body: { sha: '../../users/victim' } },
  });
  await assert.rejects(() => fetchLatestRelease('https://github.com/o/r', { fetchImpl: tSha.fetchImpl }), /invalid commit SHA/);

  // Off-origin redirect response URL is refused.
  const tRedir = stubFetch({
    '/releases/latest': { status: 200, url: 'https://evil.example/api', body: { tag_name: 'v1.0.0' } },
  });
  await assert.rejects(() => fetchLatestRelease('https://github.com/o/r', { fetchImpl: tRedir.fetchImpl }), /unexpected redirect/);
});

test('fetchPinPosition rejects traversal/non-hex SHAs before request and non-positive ahead_by counts', async () => {
  for (const [rel, pin] of [
    ['../../users', VALID_SHA_A],
    [VALID_SHA_A, 'abc?x=1'],
    [VALID_SHA_A, 'not-hex-sha'],
  ]) {
    const t = stubFetch({});
    await assert.rejects(() => fetchPinPosition('https://github.com/o/r', rel, pin, { fetchImpl: t.fetchImpl }), /invalid .* SHA/);
    assert.equal(t.calls.length, 0);
  }

  for (const ahead_by of [0, -2]) {
    const t = stubFetch({ '/compare/': { status: 200, body: { status: 'ahead', ahead_by } } });
    await assert.rejects(
      () => fetchPinPosition('https://github.com/o/r', VALID_SHA_A, VALID_SHA_B, { fetchImpl: t.fetchImpl }),
      /non-positive ahead_by/,
    );
  }
});
