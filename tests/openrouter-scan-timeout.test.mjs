// tests/openrouter-scan-timeout.test.mjs — `openrouter-runner.mjs scan` reads
// each board through the shared HTTP transport, so a board that does not answer
// is given up on after CAREER_OPS_HTTP_TIMEOUT_MS and the scan moves on.
//
// cmdScan called a bare fetch(c.api) with no signal, so a board that accepted
// the connection and then stalled held the scan until undici's own 300 s
// header timeout, once per board, and the boards are read one after another.
// It also sent no User-Agent. scan.mjs and the providers use providers/_http.mjs
// for both (10 s default timeout, the career-ops User-Agent, a body cap).
//
// Nothing here reaches the network: a preload replaces fetch() and the
// resolver the SSRF guard uses. The stalled board answers only after 60 s, as a
// slow server would; the child is killed after 30 s.
//
// Run: node --test tests/openrouter-scan-timeout.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const STUB = `
import { appendFileSync } from 'node:fs';
import { setHostResolver } from ${JSON.stringify(pathToFileURL(join(ROOT, 'liveness-browser.mjs')).href)};
// assertSafeRemoteUrl resolves each board host before the request; answer with
// a public address so no lookup reaches the real DNS.
setHostResolver(async () => ['93.184.216.34']);
globalThis.fetch = (url, init = {}) => {
  appendFileSync(process.env.STUB_LOG, JSON.stringify({
    url: String(url),
    userAgent: new Headers(init.headers).get('user-agent'),
  }) + '\\n');
  if (String(url).includes('stalled')) {
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => resolve(new Response('{"jobs":[]}', { status: 200 })), 60_000);
      init.signal?.addEventListener('abort', () => {
        clearTimeout(late);
        reject(init.signal.reason ?? new Error('aborted'));
      });
    });
  }
  if (String(url).includes('missing')) return Promise.resolve(new Response('not found', { status: 404, statusText: 'Not Found' }));
  if (String(url).includes('failing')) {
    // An error status whose body then stalls.
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<html>'));
        init.signal?.addEventListener('abort', () => controller.error(init.signal.reason ?? new Error('aborted')));
      },
    });
    return Promise.resolve(new Response(body, { status: 503, statusText: 'Service Unavailable' }));
  }
  if (String(url).includes('big')) {
    const jobs = [{ title: 'Staff Engineer', absolute_url: 'https://jobs.career-ops-test.invalid/big/1', location: { name: 'Remote' } }];
    // content=true inlines every posting body: a large board's answer passes the
    // 10 MiB body cap, while the plain list stays small.
    if (new URL(url).searchParams.has('content')) jobs[0].content = 'x'.repeat(11 * 1024 * 1024);
    return Promise.resolve(new Response(JSON.stringify({ jobs }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }
  return Promise.resolve(new Response(JSON.stringify({ jobs: [
    { title: 'Senior Backend Engineer', absolute_url: 'https://jobs.career-ops-test.invalid/acme/1', location: { name: 'Remote' } },
    { title: 'Office Manager', absolute_url: 'https://jobs.career-ops-test.invalid/acme/2', location: { name: 'Remote' } },
  ] }), { status: 200, headers: { 'content-type': 'application/json' } }));
};
`;

const PORTALS = `title_filter:
  positive:
    - Engineer
tracked_companies:
  - name: Stalled Co
    api: https://boards-api.career-ops-test.invalid/v1/boards/stalled/jobs
  - name: Missing Co
    api: https://boards-api.career-ops-test.invalid/v1/boards/missing/jobs
  - name: Failing Co
    api: https://boards-api.career-ops-test.invalid/v1/boards/failing/jobs
  - name: Big Co
    api: https://boards-api.career-ops-test.invalid/v1/boards/big/jobs?content=true
  - name: Acme
    api: https://boards-api.career-ops-test.invalid/v1/boards/acme/jobs
`;

function runScan() {
  const root = mkdtempSync(join(tmpdir(), 'or-scan-timeout-root-'));
  const cwd = mkdtempSync(join(tmpdir(), 'or-scan-timeout-cwd-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'portals.yml'), PORTALS);
    const stub = join(cwd, 'stub-fetch.mjs');
    const log = join(cwd, 'requests.jsonl');
    writeFileSync(stub, STUB);
    // A key, model or data root from the developer's shell would change which path runs.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENROUTER_|CAREER_OPS_)/.test(k)));
    Object.assign(env, {
      CAREER_OPS_ROOT: root,
      CAREER_OPS_PROFILE: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_PIPELINE: '',
      OPENROUTER_API_KEY: '',
      CAREER_OPS_HTTP_TIMEOUT_MS: '500',
      STUB_LOG: log,
    });
    const started = Date.now();
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, join(ROOT, 'openrouter-runner.mjs'), 'scan'], {
      cwd, env, encoding: 'utf8', input: '', timeout: 30_000,
    });
    const pipelinePath = join(root, 'data', 'pipeline.md');
    return {
      status: r.status,
      signal: r.signal,
      elapsed: Date.now() - started,
      out: `${r.stdout ?? ''}${r.stderr ?? ''}`,
      requests: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [],
      pipeline: existsSync(pipelinePath) ? readFileSync(pipelinePath, 'utf8') : '',
    };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const result = runScan();

test('a board that does not answer times out and the scan finishes', () => {
  assert.equal(result.signal, null, `scan was killed after ${result.elapsed} ms, still waiting on the stalled board:\n${result.out.slice(0, 800)}`);
  assert.equal(result.status, 0, result.out.slice(0, 800));
  // Two boards stall for CAREER_OPS_HTTP_TIMEOUT_MS each; with the 10 s default
  // instead of the 500 ms override the run would take over 20 s.
  assert.ok(result.elapsed < 10_000, `scan took ${result.elapsed} ms, so the 500 ms timeout was not applied:\n${result.out.slice(0, 800)}`);
  assert.match(result.out, /Stalled Co\s+→ ERROR: timed out/);
  assert.match(result.out, /Scan complete\. 2 matches, 2 new entries/);
});

test('the boards after the stalled one are still read', () => {
  assert.match(result.out, /Missing Co\s+→ HTTP 404/);
  assert.match(result.out, /Failing Co\s+→ HTTP 503/);
  assert.match(result.out, /Acme\s+→ 2 listings, 1 matched/);
  assert.match(result.pipeline, /jobs\.career-ops-test\.invalid\/acme\/1/);
  assert.doesNotMatch(result.pipeline, /acme\/2/);
});

test('a board URL with content=true is read without the inline bodies', () => {
  assert.match(result.out, /Big Co\s+→ 1 listings, 1 matched/);
  assert.match(result.pipeline, /jobs\.career-ops-test\.invalid\/big\/1/);
  const big = result.requests.find((req) => req.url.includes('/big/'));
  assert.equal(new URL(big.url).searchParams.has('content'), false, big.url);
});

test('every board request carries the career-ops User-Agent', () => {
  assert.equal(result.requests.length, 5, JSON.stringify(result.requests));
  for (const req of result.requests) assert.equal(req.userAgent, DEFAULT_USER_AGENT, req.url);
});
