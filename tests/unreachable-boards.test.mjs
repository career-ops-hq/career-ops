// tests/unreachable-boards.test.mjs — every unreachable board is filed under a
// failureCause() label, counted by cause in the sweep summary, and listed with
// its cause in data/unreachable-boards.tsv; a board answering 404 on its way to
// retirement is counted apart from the outage headline (#8848).
//
// Run: node --test tests/unreachable-boards.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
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
    // A provider's own check on the body's shape, worded the same way across providers.
    [new Error('lever: unexpected response for acme — expected an array of postings, got: []'), 'parse'],
    [new Error('epam: unexpected search response — expected data.jobs[], got: [error]'), 'parse'],
    [new Error('homerun: malformed feed — 3 <entry> tags but 2 closed entries'), 'parse'],
    [new Error('lever: unexpected response for abortco — expected an array of postings, got: []'), 'parse'],
    [new Error('bamboohr: unexpected port "8443" in https://acme.bamboohr.com:8443/careers'), 'other'],
    [Object.assign(new Error('This operation was aborted'), { name: 'AbortError', timedOut: true }), 'timeout'],
    [Object.assign(new Error('still truncated'), { truncated: true }), 'truncated'],
    [new Error('something else'), 'other'],
    [undefined, 'other'],
  ];
  for (const [err, want] of cases) assert.equal(failureCause(err), want, String(err?.message ?? err));
});

test('a malformed page in Lever\'s paged fallback is a parse failure', async () => {
  // A board too large for one response is read page by page; a page that is
  // not a list must be labeled like the single-response case, not `other`.
  const { default: lever } = await import(pathToFileURL(join(ROOT, 'providers/lever.mjs')).href);
  const pagedUrls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      if (!new URL(url).searchParams.has('limit')) throw Object.assign(new Error('HTTP body exceeded maxBytes'), { code: 'response_too_large' });
      pagedUrls.push(url);
      return { error: 'nope' };
    },
  };
  const err = await lever.fetch({ name: 'acme', careers_url: 'https://jobs.lever.co/acme' }, ctx).then(() => null, (e) => e);
  assert.ok(err, 'the malformed page must throw');
  assert.equal(pagedUrls.length, 1, 'the paged fallback ran');
  assert.equal(failureCause(err), 'parse', err.message);
});

test('a watchdog timeout is a timeout whatever the board is called', async () => {
  // Loading the scanner reads .env from the data root, so give it an empty one.
  const root = mkdtempSync(join(tmpdir(), 'career-ops-unreachable-import-'));
  const saved = { CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR: process.env.CAREER_OPS_DATA_DIR };
  Object.assign(process.env, { CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '' });
  let withTimeout;
  try {
    ({ withTimeout } = await import('../scan-ats-full.mjs'));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }

  const err = await withTimeout(new Promise(() => {}), 1, 'lever/abortboard').catch((e) => e);
  assert.match(err.message, /^lever\/abortboard: timed out after /);
  assert.equal(failureCause(err), 'timeout');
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
    writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'lever.json'), JSON.stringify(['ok-a', 'gone-b', 'gone-c', 'down-d', 'nodns-e', 'shape-f']), 'utf8');
    // Seed a row for a board that answers this time: it must leave the file.
    writeFileSync(join(dir, 'data', 'unreachable-boards.tsv'), `${store.UNREACHABLE_HEADER}\nlever\thttps://jobs.lever.co/ok-a\ttimeout\t\told\t2026-01-01T00:00:00.000Z\n`, 'utf8');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms < 2000 ? 0 : ms, ...args);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => {
  const slug = String(url).match(/api\\.lever\\.co\\/v0\\/postings\\/([^/?]+)/)?.[1] || '';
  if (slug === 'ok-a') return json([]);
  if (slug.startsWith('gone-')) return json({}, 404);
  if (slug === 'down-d') return json({}, 503);
  if (slug === 'shape-f') return json({ error: 'gone' });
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
    assert.equal(summary.unreachableBoards, 5, JSON.stringify(summary));
    assert.equal(summary.retiringBoards, 2, JSON.stringify(summary));
    assert.deepEqual(summary.unreachableByCause, { 'http-404': 2, 'http-5xx': 1, dns: 1, parse: 1 });
    assert.match(json.stderr, /done \(5 unreachable boards: 2 http-404, 1 dns, 1 http-5xx, 1 parse;/);

    const file = join(dir, 'data', 'unreachable-boards.tsv');
    assert.equal(existsSync(file), true);
    const rows = store.loadUnreachableBoards(file);
    assert.deepEqual([...rows.keys()].sort(), ['down-d', 'gone-b', 'gone-c', 'nodns-e', 'shape-f'].map((slug) => `lever\thttps://jobs.lever.co/${slug}`));
    assert.equal(rows.get('lever\thttps://jobs.lever.co/nodns-e').cause, 'dns');

    const text = run([]);
    assert.equal(text.status, 0, text.stderr);
    const out = text.stdout + text.stderr;
    assert.match(out, /Unreachable boards: 3\n/);
    assert.match(out, /by cause: +1 dns, 1 http-5xx, 1 parse\n/);
    assert.match(out, /each board, with its cause \(directory scans\): .*unreachable-boards\.tsv/);
    assert.match(out, /Retiring boards: +2 \(answered 404; skipped after 3 misses in a row\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A throwaway data root with a stubbed provider: no network, and board
// behaviour keyed on the entry's careers_url.
function stubbedSweep(ats, list, body) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-unreachable-stub-'));
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - director\n', 'utf8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cache', 'ats-companies', `${ats}.json`), JSON.stringify(list), 'utf8');
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', `${ats}.mjs`)).href)};
provider.fetchListing = undefined;
const realSetTimeout = globalThis.setTimeout;
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
${body}
`, 'utf8');
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '', CAREER_OPS_PORTALS: '',
    CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', CAREER_OPS_TRACKER: '',
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_CONNECTION_SCOPE: '0',
  };
  const argv = ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--ats', ats, '--json'];
  const rows = () => store.loadUnreachableBoards(join(dir, 'data', 'unreachable-boards.tsv'));
  return { dir, env, argv, rows };
}

test('two boards of one tenant keep separate rows', () => {
  const sweep = stubbedSweep('workday', ['acme|wd5|careers', 'acme|wd5|careers_intl'], `
provider.fetch = async (entry) => {
  if (entry.careers_url.endsWith('/careers')) throw Object.assign(new Error('HTTP 503'), { status: 503 });
  return [];
};`);
  try {
    const run = spawnSync(process.execPath, sweep.argv, { cwd: ROOT, env: sweep.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual([...sweep.rows().keys()], ['workday\thttps://acme.wd5.myworkdayjobs.com/careers']);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

// The watchdog re-reads the clock when its timer fires and waits again if the
// deadline has not passed, so firing it early means moving the clock too.
const EXPIRE = `const expire = (fn, ms) => {
  const now = Date.now;
  Date.now = () => now() + ms;
  try { fn(); } finally { Date.now = now; }
};`;

test('a fetch that returns after the board timed out leaves its row', () => {
  // The first board's watchdog fires at once and its fetch then returns; the
  // second board keeps the sweep running past that late return.
  const sweep = stubbedSweep('lever', ['late-a', 'tail-b'], `
let release;
let watchdogs = 0;
${EXPIRE}
globalThis.setTimeout = (fn, ms, ...args) => {
  if (ms === 300000 && watchdogs++ === 0) {
    return realSetTimeout(() => { expire(fn, ms); setImmediate(() => release([])); }, 20);
  }
  return realSetTimeout(fn, ms, ...args);
};
provider.fetch = async (entry) => (entry.name === 'late-a'
  ? new Promise((resolve) => { release = resolve; })
  : new Promise((resolve) => realSetTimeout(() => resolve([]), 300)));`);
  try {
    const run = spawnSync(process.execPath, sweep.argv, { cwd: ROOT, env: sweep.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).unreachableBoards, 1, run.stdout);
    assert.deepEqual([...sweep.rows().keys()], ['lever\thttps://jobs.lever.co/late-a']);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

test('a board still truncated after its retry is counted once, with a cause and a row', () => {
  // Two boards come back truncated on both passes; the third answers, since a
  // sweep no board answers exits 2. The fourth watchdog is the first board's
  // retry: it fires at once and the fetch returns afterwards.
  const sweep = stubbedSweep('workday', ['late|wd5|careers', 'tail|wd5|careers', 'up|wd5|careers'], `
let release;
let watchdogs = 0;
let lateCalls = 0;
${EXPIRE}
globalThis.setTimeout = (fn, ms, ...args) => {
  if (ms === 300000 && ++watchdogs === 4) {
    return realSetTimeout(() => { expire(fn, ms); setImmediate(() => release(truncated())); }, 20);
  }
  return realSetTimeout(fn, ms, ...args);
};
const truncated = () => Object.assign([], { workdayTruncated: 'transient' });
provider.fetch = async (entry) => {
  if (entry.name === 'up') return [];
  if (entry.name === 'late' && ++lateCalls === 2) return new Promise((resolve) => { release = resolve; });
  return new Promise((resolve) => realSetTimeout(() => resolve(truncated()), lateCalls === 2 ? 300 : 0));
};`);
  try {
    const run = spawnSync(process.execPath, sweep.argv, { cwd: ROOT, env: sweep.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const summary = JSON.parse(run.stdout);
    assert.equal(summary.unreachableBoards, 2, run.stdout);
    assert.deepEqual(summary.unreachableByCause, { timeout: 1, truncated: 1 });
    assert.deepEqual([...sweep.rows().values()].map((row) => row.cause).sort(), ['timeout', 'truncated']);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

// 'up-*' answers, since a sweep no board answers exits 2.
const FAILING_BOARD = `
provider.fetch = async (entry) => { if (entry.name.startsWith('up-')) return []; throw Object.assign(new Error('HTTP 503'), { status: 503 }); };`;

test('a report that cannot be read does not stop the scan or get overwritten', () => {
  const sweep = stubbedSweep('lever', ['down-a', 'up-b'], FAILING_BOARD);
  try {
    // A directory where the file should be: existsSync passes, readFileSync throws.
    mkdirSync(join(sweep.dir, 'data', 'unreachable-boards.tsv'));
    const run = spawnSync(process.execPath, sweep.argv.filter((a) => a !== '--json'), { cwd: ROOT, env: sweep.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const out = run.stdout + run.stderr;
    assert.match(out, /unreachable-board report unreadable/, out);
    assert.match(out, /Unreachable boards: 1/, out);
    assert.doesNotMatch(out, /each board, with its cause/, out);
    assert.equal(statSync(join(sweep.dir, 'data', 'unreachable-boards.tsv')).isDirectory(), true);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

test('the report pointer is not printed when the report write failed', () => {
  const sweep = stubbedSweep('lever', ['down-a', 'up-b'], FAILING_BOARD);
  try {
    // A directory where the temp file goes: the write fails, the sweep goes on.
    mkdirSync(join(sweep.dir, 'data', 'unreachable-boards.tsv.tmp'));
    const run = spawnSync(process.execPath, sweep.argv.filter((a) => a !== '--json'), { cwd: ROOT, env: sweep.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const out = run.stdout + run.stderr;
    assert.match(out, /unreachable-board report write failed/, out);
    assert.match(out, /Unreachable boards: 1/, out);
    assert.doesNotMatch(out, /each board, with its cause/, out);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

test('a resume with every source done does not point at a report that was never written', () => {
  const sweep = stubbedSweep('lever', ['down-a'], FAILING_BOARD);
  try {
    mkdirSync(join(sweep.dir, 'data', 'cache'), { recursive: true });
    // A checkpoint whose only source is complete, carrying earlier failures.
    // It has no `filters`, so portals.yml is not compared.
    writeFileSync(join(sweep.dir, 'data', 'cache', 'ats-full-checkpoint.json'), JSON.stringify({
      version: 1, cutoffMs: Date.now() - 86_400_000, ats: ['lever'], limit: null, includeUndated: false,
      completedSources: ['lever'], datasets: { lever: { status: 'ok', available: 1 } }, offers: [],
      counters: { totalCompaniesScanned: 1, totalErrors: 1, unreachableByCause: { 'http-5xx': 1 } },
      savedAt: new Date().toISOString(),
    }), 'utf8');
    const argv = [...sweep.argv.filter((a) => a !== '--json'), '--resume'];
    const run = spawnSync(process.execPath, argv, { cwd: ROOT, env: sweep.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const out = run.stdout + run.stderr;
    assert.match(out, /Unreachable boards: 1/, out);
    assert.equal(existsSync(join(sweep.dir, 'data', 'unreachable-boards.tsv')), false);
    assert.doesNotMatch(out, /each board, with its cause/, out);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

// child.kill('SIGTERM') never reaches a handler on Windows.
test('a --json stop saves the report and includes the cause counts', { skip: platform() === 'win32' }, async () => {
  const sweep = stubbedSweep('lever', ['down-a', 'match-b', 'hang-c'], `
provider.fetch = async (entry) => {
  if (entry.name === 'down-a') throw Object.assign(new Error('HTTP 503'), { status: 503 });
  if (entry.name === 'match-b') {
    await new Promise((resolve) => realSetTimeout(resolve, 50));
    return [{ title: 'Director of Engineering', url: 'https://jobs.example/match-b/1', company: 'Match', location: 'Remote', postedAt: Date.now(), description: '' }];
  }
  return new Promise(() => realSetTimeout(() => {}, 60000));
};`);
  try {
    const stopped = await new Promise((resolve) => {
      const child = spawn(process.execPath, sweep.argv, { cwd: ROOT, env: sweep.env });
      let stdout = '';
      let stderr = '';
      let sent = false;
      const hard = setTimeout(() => child.kill('SIGKILL'), 20_000);
      child.stderr.on('data', (buf) => {
        stderr += buf;
        if (!sent && stderr.includes('jobs.example/match-b/1')) {
          sent = true;
          setTimeout(() => child.kill('SIGTERM'), 100);
        }
      });
      child.stdout.on('data', (buf) => { stdout += buf; });
      child.on('close', (status) => { clearTimeout(hard); resolve({ status, stdout, stderr }); });
    });
    assert.equal(stopped.status, 0, stopped.stderr);
    const summary = JSON.parse(stopped.stdout);
    assert.equal(summary.stoppedEarly, true, stopped.stdout);
    assert.equal(summary.retiringBoards, 0);
    assert.deepEqual(summary.unreachableByCause, { 'http-5xx': 1 });
    assert.deepEqual([...sweep.rows().keys()], ['lever\thttps://jobs.lever.co/down-a']);
  } finally {
    rmSync(sweep.dir, { recursive: true, force: true });
  }
});

test('a seed pass that fails a board does not point at the report it never wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-unreachable-seed-'));
  try {
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n', 'utf8');
    mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms < 2000 ? 0 : ms, ...args);
const json = (status, body = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const href = typeof input === 'string' ? input : input.url;
  if (href.includes('api.ycombinator.com')) {
    return json(200, { companies: [{ name: 'Acme', slug: 'acme', website: 'https://acme.example' }], page: 1, totalPages: 1, nextPage: null });
  }
  if (href.includes('greenhouse')) return json(500);
  return json(404);
};
`, 'utf8');
    const env = {
      ...process.env,
      CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '', CAREER_OPS_PORTALS: '',
      CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', CAREER_OPS_TRACKER: '',
      CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_CONNECTION_SCOPE: '0',
    };
    delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), '--seeds', 'yc'],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout + r.stderr;
    assert.match(out, /Unreachable boards: [1-9]/, out);
    assert.doesNotMatch(out, /each board, with its cause/, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
