// tests/verify-portals-security-guards.test.mjs — regression guards for
// verify-portals.mjs: redirect SSRF/credential/downgrade blocking, ATS slug
// traversal/credential validation, worker pool concurrency bounds, and CLI
// positional / blank --file rejection.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAtsSlug, probeSlug, verifyCompanies } from '../verify-portals.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'verify-portals.mjs');
const OLD_URL = 'https://boards-api.greenhouse.io/v1/boards/old-slug/jobs';
const NEW_URL = 'https://boards-api.greenhouse.io/v1/boards/new-slug/jobs';

async function runRedirectProbe(respond) {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), redirect: init?.redirect });
    return respond(String(url));
  };
  try {
    return { result: await probeSlug('greenhouse', 'old-slug'), seen };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('probeSlug refuses redirects with credentials, internal hostnames, trailing-dot loopback IPs, or HTTPS->HTTP downgrades', async () => {
  for (const location of [
    'https://user:secret@boards-api.greenhouse.io/v1/boards/new-slug/jobs',
    'http://boards-api.greenhouse.io/v1/boards/new-slug/jobs',
    'https://localhost/v1/boards/acme/jobs',
    'https://localhost./v1/boards/acme/jobs',
    'https://api.localhost/v1/boards/acme/jobs',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://printer.local/admin',
    'http://127.0.0.1./latest/meta-data/',
  ]) {
    const { result, seen } = await runRedirectProbe(() => new Response('', { status: 301, headers: { location } }));
    assert.equal(seen.length, 1, `redirect to ${location} must not be followed`);
    assert.equal(result.status, 'missing');
    assert.equal(result.httpStatus, 301);
  }

  // Legitimate HTTPS->HTTPS board rename remains allowed.
  const ok = await runRedirectProbe((url) =>
    url === OLD_URL
      ? new Response('', { status: 301, headers: { location: NEW_URL } })
      : new Response('{"jobs":[{"id":1}]}', { status: 200, headers: { 'content-type': 'application/json' } }),
  );
  assert.equal(ok.seen.length, 2);
  assert.equal(ok.result.status, 'live');
});

test('parseAtsSlug rejects embedded credentials, custom ports, and traversal/encoded slugs across all ATSes', () => {
  for (const bad of [
    'https://user:pass@jobs.lever.co/acme',
    'https://:token@boards.greenhouse.io/acme',
    'https://jobs.lever.co:8443/acme',
    'https://boards.greenhouse.io/embed/job_board?for=.',
    'https://jobs.lever.co/%2e%2e',
    'https://jobs.lever.co/..%2fadmin',
    'https://boards-api.greenhouse.io/v1/boards/%2e%2e%2fadmin/jobs',
    'https://boards.greenhouse.io/%20acme%20',
    'https://boards.greenhouse.io/embed/job_board?for=%20acme%20',
    'https://jobs.ashbyhq.com/foo;matrix=1',
    'https://jobs.ashbyhq.com/a%2fb',
    'https://jobs.lever.co/%ZZ',
  ]) {
    assert.equal(parseAtsSlug(bad), null, bad);
  }

  assert.deepEqual(parseAtsSlug('https://jobs.lever.co./acme'), { ats: 'lever', slug: 'acme' });
  assert.deepEqual(parseAtsSlug('https://boards.greenhouse.io./stripe'), { ats: 'greenhouse', slug: 'stripe' });
  assert.deepEqual(parseAtsSlug('https://boards.greenhouse.io/%61cme'), { ats: 'greenhouse', slug: 'acme' });
  assert.deepEqual(parseAtsSlug('https://boards.greenhouse.io/acme%25'), { ats: 'greenhouse', slug: 'acme%' });
  assert.deepEqual(parseAtsSlug('https://boards.greenhouse.io/embed/job_board?for=acme%25'), { ats: 'greenhouse', slug: 'acme%' });
});

test('probeSlug rejects unsafe or traversal slugs before issuing HTTP requests', async () => {
  let called = 0;
  for (const badSlug of ['', '.', '..', '../admin', 'acme%2fprivate', '%2e%2e', 'foo;bar=1']) {
    const res = await probeSlug('greenhouse', badSlug, {
      fetchJson: async () => { called += 1; return { jobs: [] }; },
      fetchEmbed: async () => { called += 1; return ''; },
    });
    assert.equal(res.status, 'missing');
    assert.match(res.reason, /invalid slug/);
  }
  assert.equal(called, 0);
});

test('verifyCompanies handles non-positive or NaN concurrency bounds and empty input without array holes', async () => {
  const fetchJson = async () => ({ jobs: [{ id: 1 }] });
  const entries = [{ name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme' }];
  for (const concurrency of [0, -2, Number.NaN]) {
    const rows = await verifyCompanies(entries, { fetchJson, fetchText: async () => '', concurrency });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'live');
  }
  assert.deepEqual(await verifyCompanies([], { fetchJson }), []);
});

test('verifyCompanies preserves already-decoded slugs containing percent signs without double decoding', async () => {
  const seenUrls = [];
  const fetchJson = async (url) => {
    seenUrls.push(url);
    return { jobs: [{ id: 1 }] };
  };
  const rows = await verifyCompanies(
    [{ name: 'Acme%', careers_url: 'https://boards.greenhouse.io/acme%25' }],
    { fetchJson, fetchText: async () => '' },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'live');
  assert.equal(rows[0].slug, 'acme%');
  assert.deepEqual(seenUrls, ['https://boards-api.greenhouse.io/v1/boards/acme%25/jobs']);
});

test('CLI rejects stray positional arguments and whitespace-only --file before scanning', () => {
  for (const args of [['portals.yml'], ['--strict', 'extra'], ['--file', '   ']]) {
    const res = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(res.status, 1, `expected exit 1 for ${JSON.stringify(args)}, got ${res.status}`);
    assert.match(res.stderr, /unexpected argument|--file requires a value/);
    assert.doesNotMatch(`${res.stdout}${res.stderr}`, /nothing to verify/i);
  }
});
