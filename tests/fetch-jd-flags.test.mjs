// fetch-jd.mjs read its arguments positionally, so `fetch-jd.mjs --page-only
// <url>` probed "--page-only" as the URL and `fetch-jd.mjs <url> --pageonyl`
// silently fetched with the very API path the caller meant to skip — each a
// plain miss at exit 1, indistinguishable from "posting not found". Unknown
// options and extra positionals are now usage errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const POSTING = 'https://job-boards.greenhouse.io/fictional-employer/jobs/12345';

const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'fetch-jd.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, CAREER_OPS_NO_DNS_CACHE: '', NODE_USE_ENV_PROXY: '' },
});

test('an unknown option is refused with a usage error, not a silent miss', () => {
  const r = run(POSTING, '--pageonyl');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /unknown option\(s\): --pageonyl/, r.stderr);
  assert.equal(r.stdout, '');
});

test('a flag-shaped first argument is not read as the URL', () => {
  const r = run('--bogus', POSTING);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /unknown option\(s\): --bogus/, r.stderr);
});

test('--visible is a known option: it is not refused, and a mistyped one still is', () => {
  const ok = run('--help');
  assert.equal(ok.status, 0, describeSpawn(ok));
  assert.match(ok.stdout, /\[--page-only\] \[--visible\]/, ok.stdout);
  const typo = run(POSTING, '--visble');
  assert.equal(typo.status, 1, describeSpawn(typo));
  assert.match(typo.stderr, /unknown option\(s\): --visble/, typo.stderr);
  assert.match(typo.stderr, /usage: node fetch-jd\.mjs <url> \[--page-only\] \[--visible\] \[--browser\]/, typo.stderr);
  const accepted = run(POSTING, '--visible', '--bogus');
  assert.match(accepted.stderr, /unknown option\(s\): --bogus\n/, 'only the unknown flag is named, not --visible');
});

test('a second positional argument is refused', () => {
  const r = run(POSTING, 'https://acme.test/other');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /expected exactly one URL/, r.stderr);
});

// A deterministic network: dns and fetch are replaced in a preloaded module, so
// the test never leaves the machine. The page answers with a JobPosting; every
// other URL (the ATS API tier) answers 500, and each requested URL is logged.
const STUB = `
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { setHostResolver } from ${JSON.stringify(pathToFileURL(join(ROOT, 'liveness-browser.mjs')).href)};
const ip = '93.184.216.34';
// fetch-jd's pre-check resolves through liveness-browser's own resolver, which
// asks dns/promises for A, AAAA and lookup. Patching only some of those left the
// AAAA query free to reach the real network, so the resolver is replaced
// wholesale, in the same module instance fetch-jd.mjs imports.
setHostResolver(async () => [ip]);
dns.lookup = (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } opts?.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4); };
dns.promises.lookup = async (h, o) => (o?.all ? [{ address: ip, family: 4 }] : { address: ip, family: 4 });
dns.promises.resolve4 = async () => [ip];
dns.resolve4 = (h, o, cb) => (typeof o === 'function' ? o : cb)(null, [ip]);
const body = 'Build and run reliable systems for a fictional employer. You will design services, review code, and mentor colleagues across the team every day. '.repeat(12);
const html = '<html><head><script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Fixture Engineer', description: '<p>' + body + '</p>', hiringOrganization: { '@type': 'Organization', name: 'Fictional Employer' } }) + '</script></head><body><h1>Fixture Engineer</h1></body></html>';
globalThis.fetch = async (url) => {
  appendFileSync(process.env.STUB_LOG, String(url) + '\\n');
  if (String(url) === process.env.STUB_PAGE) return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
};
`;

function runStubbed(...args) {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-jd-stub-'));
  try {
    const stub = join(dir, 'stub.mjs');
    const log = join(dir, 'requests.log');
    writeFileSync(stub, STUB);
    writeFileSync(log, '');
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, join(ROOT, 'fetch-jd.mjs'), ...args], {
      cwd: ROOT, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, CAREER_OPS_NO_DNS_CACHE: '', NODE_USE_ENV_PROXY: '', STUB_LOG: log, STUB_PAGE: POSTING },
    });
    return { r, requests: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('--page-only before the URL reads the page and skips the ATS API tier', () => {
  const { r, requests } = runStubbed('--page-only', POSTING);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.stdout, /Fixture Engineer/, r.stdout);
  assert.deepEqual(requests, [POSTING], 'only the page may be requested');
});

test('without --page-only the ATS API tier is tried first (control)', () => {
  const { r, requests } = runStubbed(POSTING);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.ok(requests.length >= 2 && /boards-api\.greenhouse\.io/.test(requests[0]), requests.join('\n'));
  assert.equal(requests.at(-1), POSTING);
});
