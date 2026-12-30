// fetch-jd.mjs must end with process.exitCode, never process.exit(), once a
// request has run: on Windows, Node 24 aborts on process.exit() right after a
// request (nodejs/node#56645; the numbers are in fetch-jd.mjs). A local server
// never triggered the abort (HTTP or HTTPS, a gzipped body, an answer delayed
// up to 1.5 s), so these tests don't wait for it. The preload stubs fetch and
// turns any process.exit() call into exit 99, which fails on every platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const POSTING = 'https://job-boards.greenhouse.io/fictional-employer/jobs/12345';

function runFetchJd(preloadBody, extraArgs = [], posting = POSTING, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-jd-exit-'));
  try {
    const preload = join(dir, 'preload.mjs');
    // The child checks the host with its own DNS before fetch runs; a fixed
    // answer keeps the stubbed status in charge offline.
    writeFileSync(preload, `import { writeSync } from 'node:fs';
import { setHostResolver } from ${JSON.stringify(pathToFileURL(join(ROOT, 'liveness-browser.mjs')).href)};
setHostResolver(async () => ['93.184.216.34']);
const exit = process.exit;
process.exit = (code) => { writeSync(2, 'process.exit called with ' + code + '\\n'); exit(99); };
${preloadBody}`);
    return spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'fetch-jd.mjs'), posting, ...extraArgs],
      // Either variable set in the caller's shell makes the page fetch miss
      // before the stubbed status is read.
      { cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, CAREER_OPS_NO_DNS_CACHE: '', NODE_USE_ENV_PROXY: '', ...env } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a miss exits 1, silently, without calling process.exit', () => {
  const result = runFetchJd(`globalThis.fetch = async () => new Response('', { status: 500 });`);
  assert.equal(result.status, 1, describeSpawn(result));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('a posting page answering 404 exits 3 as closed, without calling process.exit', () => {
  const result = runFetchJd(`globalThis.fetch = async () => new Response('', { status: 404 });`);
  assert.equal(result.status, 3, describeSpawn(result));
  assert.equal(result.stdout, 'CLOSED_POSTING HTTP 404');
  assert.equal(result.stderr, '');
});

test('a Telegram post permalink answering 404 is a miss, not a closed posting', () => {
  const result = runFetchJd(`globalThis.fetch = async () => new Response('', { status: 404 });`,
    [], 'https://t.me/devjobs/12453');
  assert.equal(result.status, 1, describeSpawn(result));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('--visible on a page with several postings exits 4 as ambiguous, so the caller reads no browser text', () => {
  const ld = (title) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title, description: '<p>' + 'You will design and run production services. '.repeat(30) + '</p>' })}</script>`;
  const listing = `<html><head>${ld('Job One')}${ld('Job Two')}</head><body><main>Open roles</main></body></html>`;
  const result = runFetchJd(`globalThis.fetch = async () => new Response(${JSON.stringify(listing)}, { status: 200, headers: { 'content-type': 'text/html' } });`,
    ['--visible'], 'https://careers.example.com/job/1');
  assert.equal(result.status, 4, describeSpawn(result));
  assert.equal(result.stdout, 'AMBIGUOUS_POSTING');
  assert.equal(result.stderr, '');
});

test('--browser is not sent to a page that asks for a CAPTCHA, but is to a plain Cloudflare page', () => {
  // The browser reader looks for portals.yml first, so its warning about a
  // broken one shows that it ran; no Chromium is needed to tell.
  const dir = mkdtempSync(join(tmpdir(), 'fetch-jd-captcha-'));
  try {
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, 'browser_retry: [');
    // Neither a shell setting nor the data root's .env may start a real browser.
    const env = {
      CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: portals,
      PLAYWRIGHT_BROWSERS_PATH: dir, PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: join(dir, 'no-chromium'), CAREER_OPS_BROWSER_AUTODETECT: '0',
    };
    const read = (page, { status = 200, url = 'https://careers.example.com/job/1', api = null } = {}) => runFetchJd(`globalThis.fetch = async (input) => {
  const api = ${JSON.stringify(api)};
  if (api && String(input).includes('/wday/cxs/')) return new Response(api.body, { status: api.status, headers: { 'content-type': 'text/html' } });
  return new Response(${JSON.stringify(page)}, { status: ${status}, headers: { 'content-type': 'text/html' } });
};`, ['--browser'], url, env);
    const captcha = read('<title>Just a moment...</title><main>Please verify that you are human to continue</main>');
    assert.equal(captcha.status, 1, describeSpawn(captcha));
    assert.equal(captcha.stdout, '');
    assert.match(captcha.stderr, /^fetch-jd: bot_challenge: [^\n]*\n$/);
    const cloudflare = read('<title>Just a moment...</title><main>Checking</main>');
    assert.match(cloudflare.stderr, /portals\.yml is not readable/, describeSpawn(cloudflare));
    const check = '<title>Acme</title><main>Please verify that you are human to continue</main>';
    for (const status of [403, 429]) assert.match(read(check, { status }).stderr, new RegExp(`^fetch-jd: bot_challenge: HTTP ${status}: [^\\n]*\\n$`));
    assert.match(read('Too many requests', { status: 429 }).stderr, /portals\.yml is not readable/, 'a plain 429 is still tried');
    const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
    for (const status of [403, 200]) {
      const walled = read('<main>Menu</main>', { url, api: { status, body: check } });
      assert.match(walled.stderr, /^fetch-jd: bot_challenge: [^\n]*\n$/, describeSpawn(walled));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--browser is not sent to a site that does not allow automated access, and neither is a request', () => {
  const env = { CAREER_OPS_PORTALS: join(ROOT, 'no-such-portals.yml'), PLAYWRIGHT_BROWSERS_PATH: ROOT, PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: join(ROOT, 'no-chromium'), CAREER_OPS_BROWSER_AUTODETECT: '0' };
  const preload = `globalThis.fetch = async (input) => {
  if (/finn\\.no/.test(String(input))) { writeSync(2, 'asked finn.no\\n'); return new Response('{}'); }
  return new Response(null, { status: 302, headers: { location: 'https://www.finn.no/job/ad/100001' } });
};`;
  // The second has the path of an Eightfold posting, whose API is on the same host.
  for (const url of ['https://careers.example.com/job/1', 'https://www.finn.no/careers?pid=100001', 'https://www.finn.no/job/ad/100001']) {
    const result = runFetchJd(preload, ['--browser'], url, env);
    assert.equal(result.status, 1, describeSpawn(result));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^fetch-jd: automation_refused: finn\.no does not allow automated access[^\n]*\n$/, describeSpawn(result));
  }
});

test('an error after the request exits 1 with its message, without calling process.exit', () => {
  // A hit whose JD cannot be written: main() rejects after its request, which
  // is what sends it to the catch handler.
  const result = runFetchJd(`globalThis.fetch = async () => new Response(JSON.stringify({ title: 'Fixture Engineer', content: '<p>Builds fixtures.</p>' }));
process.stdout.write = () => { throw new Error('stdout closed'); };`);
  assert.equal(result.status, 1, describeSpawn(result));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'fetch-jd: unexpected error — stdout closed\n');
});
