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

function runFetchJd(preloadBody, extraArgs = [], posting = POSTING, { livenessLog = '', pages = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-jd-exit-'));
  try {
    const preload = join(dir, 'preload.mjs');
    const log = join(dir, 'liveness-checks.tsv');
    writeFileSync(log, livenessLog);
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
      { cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, CAREER_OPS_NO_DNS_CACHE: '', NODE_USE_ENV_PROXY: '', CAREER_OPS_LIVENESS_LOG: log, MOCK_PAGES: JSON.stringify(pages) } });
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

test('an error after the request exits 1 with its message, without calling process.exit', () => {
  // A hit whose JD cannot be written: main() rejects after its request, which
  // is what sends it to the catch handler.
  const result = runFetchJd(`globalThis.fetch = async () => new Response(JSON.stringify({ title: 'Fixture Engineer', content: '<p>Builds fixtures.</p>' }));
process.stdout.write = () => { throw new Error('stdout closed'); };`);
  assert.equal(result.status, 1, describeSpawn(result));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'fetch-jd: unexpected error — stdout closed\n');
});

test('the JD of a posting whose own page is gone is read from the address the liveness check confirmed', () => {
  const gone = 'https://careers.example.com/o/engineer-1';
  const board = 'https://acmegmbh.recruitee.com/o/engineer-1';
  const jobPostingScript = `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Engineer', description: '<p>' + 'You will design and run production services. '.repeat(30) + '</p>' })}</script>`;
  // Every address answers 404 except the ones in MOCK_PAGES (address -> HTML, or an HTTP status).
  const stub = `const pages = JSON.parse(process.env.MOCK_PAGES);
globalThis.fetch = async (url) => {
  const page = pages[String(url?.url ?? url)] ?? 404;
  const html = typeof page === 'string';
  return new Response(html ? page : '', { status: html ? 200 : page, headers: { 'content-type': 'text/html' } });
};`;
  const jd = `<html><head>${jobPostingScript}</head><body></body></html>`;
  const insecure = board.replace('https:', 'http:');
  const pages = { [board]: jd, [insecure]: jd }; // the http address is readable, and must not be read
  const row = (result, address) => `url\tchecked_at\tresult\tcode\tposting_url\n${gone}\t2026-12-26\t${result}\t\t${address}\n`;

  for (const status of [404, 410]) {
    const found = runFetchJd(stub, [], gone, { livenessLog: row('active', board), pages: { ...pages, [gone]: status } });
    assert.equal(found.status, 0, describeSpawn(found));
    assert.match(found.stdout, /design and run production services/);
  }

  for (const livenessLog of ['', row('active', ''), row('expired', board), row('uncertain', board), row('active', insecure)]) {
    const closed = runFetchJd(stub, [], gone, { livenessLog, pages });
    assert.equal(closed.status, 3, describeSpawn(closed));
  }

  // The stored address is gone too: closed. It cannot be read: a miss, not a closure.
  for (const [status, exit] of [[404, 3], [500, 1]]) {
    const failed = runFetchJd(stub, [], gone, { livenessLog: row('active', board), pages: { ...pages, [board]: status } });
    assert.equal(failed.status, exit, describeSpawn(failed));
  }

  // The page is back and says the role is filled: that outranks the stored address.
  const filled = '<html><body><main><h1>Engineer</h1><p>This position has been filled.</p></main></body></html>';
  const back = runFetchJd(stub, [], gone, { livenessLog: row('active', board), pages: { ...pages, [gone]: filled } });
  assert.equal(back.status, 3, describeSpawn(back));
});
