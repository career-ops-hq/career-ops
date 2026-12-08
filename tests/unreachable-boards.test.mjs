// tests/unreachable-boards.test.mjs — every unreachable board is filed under a
// failureCause() label, counted by cause in the sweep summary, and listed with
// its cause in data/unreachable-boards.tsv; a board answering 404 on its way to
// retirement is counted apart from the outage headline (#8848).
//
// Run: node --test tests/unreachable-boards.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { failureCause } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
const store = await import(pathToFileURL(join(ROOT, 'unreachable-boards.mjs')).href);

const httpErr = (status, extra = {}) => Object.assign(new Error(`HTTP ${status}`), { status, ...extra });
const fetchFailed = (cause) => Object.assign(new TypeError('fetch failed'), { cause });
const coded = (code, message = code) => Object.assign(new Error(message), { code });

test('failureCause gives one stable label per kind of failure', () => {
  const cases = [
    [httpErr(404), 'http-404'],
    [httpErr(403), 'http-403'],
    [httpErr(410), 'http-4xx'],
    [httpErr(503), 'http-5xx'],
    [httpErr(429), 'rate-limited'],
    [Object.assign(new Error('rate limit'), { rateLimited: true, status: 403 }), 'rate-limited'],
    [httpErr(302, { location: 'https://example.com/' }), 'redirect'],
    [fetchFailed(new Error('unexpected redirect')), 'redirect'],
    [fetchFailed(coded('ENOTFOUND', 'getaddrinfo ENOTFOUND x')), 'dns'],
    [fetchFailed(coded('EAI_AGAIN')), 'dns'],
    [fetchFailed(coded('UND_ERR_CONNECT_TIMEOUT')), 'timeout'],
    [fetchFailed(fetchFailed(coded('ECONNRESET'))), 'connection'],
    [fetchFailed(coded('CERT_HAS_EXPIRED')), 'tls'],
    [fetchFailed(coded('ECAREEROPS_BLOCKED_ADDRESS')), 'blocked-address'],
    [coded('response_too_large'), 'too-large'],
    [Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }), 'aborted'],
    [new Error('This operation was aborted'), 'aborted'],
    [Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }), 'timeout'],
    [new SyntaxError('Unexpected token < in JSON'), 'parse'],
    [new Error('something else'), 'other'],
    [undefined, 'other'],
  ];
  for (const [err, want] of cases) assert.equal(failureCause(err), want, String(err?.message ?? err));
});

test('the store keeps one row per failing board and drops a board that answers again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-unreachable-'));
  const file = join(dir, 'unreachable-boards.tsv');
  try {
    const rows = store.loadUnreachableBoards(file);
    assert.equal(store.recordUnreachableBoard(rows, 'icims', 'acme', fetchFailed(new Error('unexpected redirect')), 0), 'redirect');
    assert.equal(store.recordUnreachableBoard(rows, 'bamboohr', 'gone', httpErr(302, { location: 'https://gone.bamboohr.com/x\tinjected\nrow' }), 0), 'redirect');
    assert.equal(store.recordUnreachableBoard(rows, 'lever', 'dead', httpErr(404), 0), 'http-404');
    store.recordUnreachableBoard(rows, 'lever', 'dead', httpErr(503), 1000); // latest check wins
    store.recordUnreachableBoard(rows, 'lever', 'back', httpErr(500), 0);
    store.clearUnreachableBoard(rows, 'lever', 'back');
    store.saveUnreachableBoards(file, rows);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines[0], store.UNREACHABLE_HEADER);
    assert.equal(lines.length, 4, lines.join('\n'));
    for (const line of lines) assert.equal(line.split('\t').length, 6, line);
    const reloaded = store.loadUnreachableBoards(file);
    assert.equal(reloaded.get('lever\tdead').cause, 'http-5xx');
    assert.equal(reloaded.get('lever\tdead').status, '503');
    assert.equal(reloaded.has('lever\tback'), false);
    assert.match(reloaded.get('bamboohr\tgone').detail, /^-> https:\/\/gone\.bamboohr\.com\/x injected row$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isRetiringFailure matches a first-page 404 only', () => {
  assert.equal(store.isRetiringFailure(httpErr(404)), true);
  assert.equal(store.isRetiringFailure(httpErr(404, { firstPage: true })), true);
  assert.equal(store.isRetiringFailure(httpErr(404, { firstPage: false })), false);
  assert.equal(store.isRetiringFailure(httpErr(503)), false);
});

test('formatCauseCounts lists causes largest first and leaves out zeros', () => {
  assert.equal(store.formatCauseCounts({ timeout: 2, redirect: 9, 'http-404': 0, dns: 2 }), '9 redirect, 2 dns, 2 timeout');
  assert.equal(store.formatCauseCounts({}), '');
});

// End to end: a Lever sweep where boards fail in different ways.
test('a sweep reports unreachable boards by cause, counts 404s as retiring, and writes the TSV', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-unreachable-sweep-'));
  try {
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n', 'utf8');
    mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
    writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'lever.json'), JSON.stringify(['ok-a', 'gone-b', 'gone-c', 'down-d', 'nodns-e']), 'utf8');
    // Seed a row for a board that answers this time: it must leave the file.
    writeFileSync(join(dir, 'data', 'unreachable-boards.tsv'), `${store.UNREACHABLE_HEADER}\nlever\tok-a\ttimeout\t\told\t2026-01-01T00:00:00.000Z\n`, 'utf8');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms < 2000 ? 0 : ms, ...args);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => {
  const slug = String(url).match(/api\\.lever\\.co\\/v0\\/postings\\/([^/?]+)/)?.[1] || '';
  if (slug === 'ok-a') return json([]);
  if (slug.startsWith('gone-')) return json({}, 404);
  if (slug === 'down-d') return json({}, 503);
  if (slug === 'nodns-e') {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND api.lever.co'), { code: 'ENOTFOUND' });
    return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause }));
  }
  return json({}, 404);
};
`, 'utf8');
    const env = {
      ...process.env,
      CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '', CAREER_OPS_PORTALS: '',
      CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', CAREER_OPS_TRACKER: '',
      CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_CONNECTION_SCOPE: '0',
    };
    delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
    const run = (args) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--ats', 'lever', ...args],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });

    const json = run(['--json']);
    assert.equal(json.status, 0, json.stderr);
    const summary = JSON.parse(json.stdout);
    assert.equal(summary.unreachableBoards, 4, JSON.stringify(summary));
    assert.equal(summary.retiringBoards, 2, JSON.stringify(summary));
    assert.deepEqual(summary.unreachableByCause, { 'http-404': 2, 'http-5xx': 1, dns: 1 });
    assert.match(json.stderr, /done \(4 unreachable boards: 2 http-404, 1 dns, 1 http-5xx;/);

    const file = join(dir, 'data', 'unreachable-boards.tsv');
    assert.equal(existsSync(file), true);
    const rows = store.loadUnreachableBoards(file);
    assert.deepEqual([...rows.keys()].sort(), ['lever\tdown-d', 'lever\tgone-b', 'lever\tgone-c', 'lever\tnodns-e']);
    assert.equal(rows.get('lever\tnodns-e').cause, 'dns');

    const text = run([]);
    assert.equal(text.status, 0, text.stderr);
    const out = text.stdout + text.stderr;
    assert.match(out, /Unreachable boards: 2\n/);
    assert.match(out, /by cause: +1 dns, 1 http-5xx\n/);
    assert.match(out, /Retiring boards: +2 \(answered 404; skipped after 3 misses in a row\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
