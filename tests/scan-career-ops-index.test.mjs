// scan.mjs with the career-ops index: the real scan against a scratch data
// root, with globalThis.fetch replaced by an --import preload that serves one
// fake Greenhouse board and a fake index, and logs every request. No network.
//
// Covers: the default (ask) without a terminal sends and stores nothing and
// prints one line; --index-consent yes|no saves the answer with its line;
// ask without a terminal sends and stores nothing; the config wins over a stored answer; dedup of index cards
// against the user's portal, scan-history and pipeline (the portal keeps its
// copy); the watermark write; a dead server leaves the scan running with one
// line; --index-debug prints and sends nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import {
  INDEX_MAX_SEARCHES, INDEX_OFF_LINE, INDEX_ON_LINE, INDEX_PRODUCT_NAME, INDEX_UNASKED_ALONE_LINE, INDEX_UNASKED_LINE,
} from '../lib/career-ops-index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BUILT = '2026-12-01T00:51:18Z';
const PORTAL_URL = 'https://jobs.example.com/acme/portal-1';
const HISTORY_URL = 'https://jobs.example.com/exampleco/history-1';
const PIPELINE_URL = 'https://jobs.example.com/bigco/pipeline-1';
const NEW_URL = 'https://jobs.example.com/bigco/new-1';

const GREENHOUSE = { jobs: [{ id: 1, title: 'Platform Engineer', absolute_url: PORTAL_URL, location: { name: 'Remote' }, first_published: '2026-11-30T00:00:00Z' }] };

const card = (id, title, employer, url, locations = ['Remote']) => ({ id, title, employer: { name: employer }, locations, url, first_seen_at: '2026-11-30T10:00:00Z' });
const INDEX = {
  jsonrpc: '2.0',
  id: 1,
  result: {
    content: [{ type: 'text', text: 'notice' }],
    structuredContent: {
      notice: 'third-party data',
      results: [
        card('jc_000000000000000000000001', 'Platform Engineer', 'Acme', PORTAL_URL),
        card('jc_000000000000000000000002', 'Data Engineer', 'ExampleCo', HISTORY_URL),
        card('jc_000000000000000000000003', 'Backend Engineer', 'BigCo', PIPELINE_URL),
        card('jc_000000000000000000000004', 'Frontend Engineer', 'BigCo', NEW_URL),
      ],
      total: 4,
      catalog: { built_at: BUILT },
      next_step: 'x',
    },
    isError: false,
  },
};

// Values come from the environment, never spliced into this source.
const PRELOAD = [
  "import fs, { appendFileSync } from 'node:fs';",
  "import { spawn } from 'node:child_process';",
  "import { syncBuiltinESMExports } from 'node:module';",
  'const log = process.env.FAKE_LOG;',
  'let indexCalls = 0;',
  // The disk is full for the held list, once: the scan after it can save.
  "if (process.env.FAKE_HELD_FULL_ONCE && !fs.existsSync(log + '.held-failed')) {",
  '  const write = fs.writeFileSync;',
  '  fs.writeFileSync = (path, ...rest) => {',
  "    if (!/career-ops-map-held\\.jsonl\\.\\d+\\.tmp$/.test(String(path))) return write(path, ...rest);",
  "    write(log + '.held-failed', '');",
  "    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });",
  '  };',
  '  syncBuiltinESMExports();',
  '}',
  // What happens as the scan goes to take the held list's lock: it is stopped
  // there, or another scan saves its own recheck list.
  "if (process.env.FAKE_AT_HELD_LOCK) {",
  '  const mkdir = fs.mkdirSync;',
  '  fs.mkdirSync = (path, ...rest) => {',
  "    if (/career-ops-map-held\\.jsonl\\.lock$/.test(String(path))) {",
  "      if (process.env.FAKE_AT_HELD_LOCK === 'stop') process.kill(process.pid, 'SIGKILL');",
  "      fs.writeFileSync('data/.career-ops-map-recheck.jsonl', process.env.FAKE_AT_HELD_LOCK);",
  '    }',
  '    return mkdir(path, ...rest);',
  '  };',
  '  syncBuiltinESMExports();',
  '}',
  // As the scan goes to replace the Map's state file, someone runs
  // --index-consent no. The scan goes on once that no is in the file, or once
  // that command stands before the file's lock.
  'const STATE = /\\.career-ops-index\\.json$/;',
  "if (process.env.FAKE_NO_AT_STATE_SAVE === 'scan') {",
  '  const rename = fs.renameSync;',
  '  let said = false;',
  '  fs.renameSync = (from, to) => {',
  '    if (said || !STATE.test(String(to))) return rename(from, to);',
  '    said = true;',
  // It shares stderr, so the test's spawnSync waits for it too.
  "    spawn(process.execPath, [...process.execArgv, process.env.FAKE_SCAN, '--index-consent', 'no'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, FAKE_NO_AT_STATE_SAVE: 'no' } });",
  '    const deadline = Date.now() + 20_000;',
  "    while (!fs.existsSync(log + '.at-lock') && !/\"no\"/.test(fs.readFileSync(to, 'utf-8'))) {",
  "      if (Date.now() > deadline) throw new Error('--index-consent no never got to the state file');",
  '      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);',
  '    }',
  '    return rename(from, to);',
  '  };',
  '  syncBuiltinESMExports();',
  '}',
  // Someone at a terminal, so the scan can ask its question.
  "if (process.env.FAKE_TTY) for (const io of [process.stdin, process.stdout, process.stderr]) Object.defineProperty(io, 'isTTY', { value: true });",
  // The state file's lock: the no above says it got there; or another command
  // saves the file just before this scan gets the lock.
  "if (process.env.FAKE_NO_AT_STATE_SAVE === 'no' || process.env.FAKE_AT_STATE_LOCK) {",
  '  const mkdir = fs.mkdirSync;',
  '  fs.mkdirSync = (path, ...rest) => {',
  "    if (/\\.career-ops-index\\.json\\.lock$/.test(String(path))) {",
  "      if (process.env.FAKE_AT_STATE_LOCK) fs.writeFileSync('data/.career-ops-index.json', process.env.FAKE_AT_STATE_LOCK);",
  "      else fs.writeFileSync(log + '.at-lock', '');",
  '    }',
  '    return mkdir(path, ...rest);',
  '  };',
  '  syncBuiltinESMExports();',
  '}',
  'globalThis.fetch = async (input, init = {}) => {',
  '  const url = String(input?.url ?? input);',
  "  appendFileSync(log, `${(init.method || 'GET').toUpperCase()} ${url} ${init.body ?? ''}\\n`);",
  "  const json = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });",
  "  if (url.startsWith('https://mcp.career-ops.org/')) {",
  "    if (process.env.FAKE_STATE_DURING_FETCH) fs.writeFileSync('data/.career-ops-index.json', process.env.FAKE_STATE_DURING_FETCH);",
  "    if (process.env.FAKE_INDEX_DOWN) return new Response('down', { status: 503 });",
  "    if (process.env.FAKE_INDEX_429_AFTER && ++indexCalls > Number(process.env.FAKE_INDEX_429_AFTER)) return new Response('slow down', { status: 429, headers: { 'retry-after': '45' } });",
  "    if (process.env.FAKE_CLOCK_JUMP_MS) { const now = Date.now; Date.now = () => now() + Number(process.env.FAKE_CLOCK_JUMP_MS); }",
  '    return json(process.env.FAKE_INDEX);',
  '  }',
  "  if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/acme/jobs')) return json(process.env.FAKE_GH);",
  "  if (JSON.parse(process.env.FAKE_LIVE || '[]').includes(url)) return json(JSON.stringify({ id: Number(url.split('/').pop()), title: 'ML Engineer', absolute_url: url }));",
  // Workday is down, so --verify cannot decide about its postings.
  "  if (new URL(url).hostname.endsWith('.myworkdayjobs.com')) return new Response('down', { status: 503 });",
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

/** The date each search in the logged requests asks from. */
const sinceDates = (requests) => requests.flatMap((r) => r.match(/"first_seen_since":"([^"]+)"/)?.[1] ?? []);
const firstSince = (requests) => sinceDates(requests)[0];

/** Host of a logged request line, "METHOD url body". */
function requestHost(line) {
  try { return new URL(line.split(' ')[1]).hostname; } catch { return ''; }
}

function runScan({ index, boards = ['job_boards: []'], state = null, args = ['--dry-run', '--json'], down = false, portalsExtra = [], extraCards = [], then = [], files = {}, dirs = [], live = [], extraEnv = {}, keep = false, alone = false, keywords = ['Engineer'], pause = 0, input }) {
  const dir = mkdtempSync(join(tmpdir(), 'co-scan-index-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'config', 'profile.yml'), '{}\n');
  writeFileSync(join(dir, 'data', 'scan-history.tsv'),
    `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${HISTORY_URL}\t2026-11-20\tgreenhouse-api\tData Engineer\tExampleCo\tadded\n`);
  writeFileSync(join(dir, 'data', 'pipeline.md'), `# Pipeline — Pending URLs\n\n## Pending\n\n- [ ] ${PIPELINE_URL} | BigCo | Backend Engineer\n\n## Processed\n`);
  if (state) writeFileSync(join(dir, 'data', '.career-ops-index.json'), JSON.stringify(state));
  for (const name of dirs) mkdirSync(join(dir, name), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const portals = [
    ...(index === undefined ? [] : [`index: ${index}`]),
    'title_filter:',
    '  positive:',
    ...keywords.map((kw) => `    - "${kw}"`),
    ...(alone ? [] : ['tracked_companies:', '  - name: Acme', '    careers_url: https://boards.greenhouse.io/acme']),
    ...boards,
    ...portalsExtra,
    '',
  ].join('\n');
  writeFileSync(join(dir, 'portals.yml'), portals);
  const preload = join(dir, 'fake-fetch.mjs');
  writeFileSync(preload, PRELOAD);
  const log = join(dir, 'requests.log');
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete env[name];
  // CI is set on GitHub's runners; the scan treats it as unattended (no share suggestion).
  delete env.CI;
  const indexBody = extraCards.length
    ? { ...INDEX, result: { ...INDEX.result, structuredContent: { ...INDEX.result.structuredContent, results: [...INDEX.result.structuredContent.results, ...extraCards] } } }
    : INDEX;
  const spawn = (argv) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), '--quiet', ...argv], {
    cwd: dir,
    input,
    encoding: 'utf-8',
    timeout: 60_000,
    env: {
      ...env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_PORTALS: join(dir, 'portals.yml'),
      CAREER_OPS_HTTP_CACHE: '0',
      FAKE_LOG: log,
      FAKE_SCAN: join(ROOT, 'scan.mjs'),
      FAKE_GH: JSON.stringify(GREENHOUSE),
      FAKE_INDEX: JSON.stringify(indexBody),
      FAKE_LIVE: JSON.stringify(live),
      ...(down ? { FAKE_INDEX_DOWN: '1' } : {}),
      ...extraEnv,
    },
  });
  const result = spawn(args);
  // The held file as the scan left it, before any follow-up run moves it.
  const heldPath = join(dir, 'data', 'career-ops-map-held.jsonl');
  const readHeld = () => { try { return readFileSync(heldPath, 'utf-8'); } catch { return null; /* absent (or not a file) */ } };
  const held = readHeld();
  // Dates in requests have one-second steps; a test that compares them waits past one.
  if (pause) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
  const later = then.map((argv) => spawn(argv));
  const heldAfter = readHeld();
  const pipeline = readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8');
  const requests = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean) : [];
  const statePath = join(dir, 'data', '.career-ops-index.json');
  const savedState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf-8')) : null;
  const recheckPath = join(dir, 'data', '.career-ops-map-recheck.jsonl');
  let recheck = null;
  try { recheck = readFileSync(recheckPath, 'utf-8'); } catch { /* absent (or not a file) */ }
  const sharePath = join(dir, 'data', 'share-companies.json');
  const shareState = existsSync(sharePath) ? JSON.parse(readFileSync(sharePath, 'utf-8')) : null;
  if (!keep) rmSync(dir, { recursive: true, force: true });
  const indexRequests = requests.filter((r) => requestHost(r) === 'mcp.career-ops.org');
  let receipt = null;
  try { receipt = JSON.parse(result.stdout); } catch { /* not --json */ }
  return { result, requests, indexRequests, savedState, receipt, later, pipeline, held, heldAfter, recheck, shareState, dir };
}

test('index absent: the default (ask) without a terminal sends and stores nothing, and says how to answer once', () => {
  const { result, indexRequests, receipt, savedState } = runScan({});
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(indexRequests, []);
  assert.equal(receipt.index, undefined);
  assert.equal(savedState, null);
  assert.equal(result.stderr.split('\n').filter((l) => l === INDEX_UNASKED_LINE).length, 1, result.stderr);
});

test('--index-consent no: the no is saved, its line comes once, and later scans send nothing and say nothing', () => {
  const said = runScan({ args: ['--index-consent', 'no'] });
  assert.equal(said.result.status, 0, describeSpawn(said.result));
  assert.deepEqual(said.requests, [], 'saving the answer runs no scan');
  assert.equal(said.savedState.consent, 'no');
  assert.match(said.savedState.consent_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(said.result.stderr.split('\n').filter((l) => l === INDEX_OFF_LINE).length, 1, said.result.stderr);
  const later = runScan({ state: said.savedState });
  assert.equal(later.result.status, 0, describeSpawn(later.result));
  assert.deepEqual(later.indexRequests, []);
  assert.doesNotMatch(later.result.stderr, new RegExp(`${INDEX_PRODUCT_NAME} (off|on)\\.|not asked`));
});

test('--index-consent yes: the yes is saved with its line, and the next scan uses the index without a line', () => {
  const said = runScan({ args: ['--index-consent=YES'] });
  assert.equal(said.result.status, 0, describeSpawn(said.result));
  assert.deepEqual(said.requests, []);
  assert.equal(said.savedState.consent, 'yes');
  assert.equal(said.result.stderr.split('\n').filter((l) => l === INDEX_ON_LINE).length, 1, said.result.stderr);
  const later = runScan({ state: said.savedState });
  assert.equal(later.indexRequests.length, 1, describeSpawn(later.result));
  assert.doesNotMatch(later.result.stderr, new RegExp(`${INDEX_PRODUCT_NAME} (off|on)\\.|not asked`));
});

test('--index-consent: anything but yes or no is refused and saves nothing; --dry-run saves nothing', () => {
  for (const args of [['--index-consent', 'maybe'], ['--index-consent']]) {
    const bad = runScan({ args });
    assert.equal(bad.result.status, 1, describeSpawn(bad.result));
    assert.equal(bad.savedState, null);
  }
  const dry = runScan({ args: ['--index-consent', 'yes', '--dry-run'] });
  assert.equal(dry.result.status, 0, describeSpawn(dry.result));
  assert.equal(dry.savedState, null);
  assert.match(dry.result.stderr, /not saved under --dry-run/);
});

test('--index-consent with index: off in portals.yml saves the answer and says portals.yml wins', () => {
  const { result, savedState } = runScan({ index: 'off', args: ['--index-consent', 'yes'] });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(savedState.consent, 'yes');
  assert.match(result.stderr, /index: off in portals\.yml wins over this answer/);
});

test('index: ask without a terminal neither asks, sends nor stores', () => {
  const { result, indexRequests, savedState } = runScan({ index: 'ask' });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.doesNotMatch(result.stderr, /Search the career-ops Map too/);
  assert.deepEqual(indexRequests, []);
  assert.equal(savedState, null);
});

test('index: ask with a stored yes uses it; index: off wins over a stored yes', () => {
  const asked = runScan({ index: 'ask', state: { consent: 'yes' } });
  assert.equal(asked.indexRequests.length, 1, describeSpawn(asked.result));
  const off = runScan({ index: 'off', state: { consent: 'yes' } });
  assert.deepEqual(off.indexRequests, []);
  const on = runScan({ index: 'on', state: { consent: 'no' } });
  assert.equal(on.indexRequests.length, 1, 'index: on wins over a stored no');
});

test('index: on dedups against the portal, scan-history and pipeline, and the portal keeps its copy', () => {
  const { result, receipt, indexRequests } = runScan({ index: 'on' });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(indexRequests.length, 1);
  // Only filters travel: the request body's arguments.
  const body = JSON.parse(indexRequests[0].split(' ').slice(2).join(' '));
  assert.deepEqual(Object.keys(body.params.arguments).sort(), ['first_seen_since', 'limit', 'query']);
  assert.equal(body.params.arguments.query, 'Engineer*');
  assert.deepEqual(receipt.added_urls.sort(), [NEW_URL, PORTAL_URL].sort());
  assert.deepEqual(receipt.index, { state: 'read', found: 4, sent: { searches: 1, filters: [] }, new_companies: [{ company: 'BigCo', offers: 1 }], held: [], per_company: 5 });
  // BigCo is not one of the user's portals: the Map found it. Acme is.
  assert.match(result.stderr, /^ {2}\+ BigCo \| Frontend Engineer \|.*\[Map · not in your portals\] \[first seen by the Map 2026-11-30\]$/m);
  assert.match(result.stderr, /^ {2}\+ Acme \| Platform Engineer \| Remote$/m);
  assert.match(result.stderr, /^career-ops Map: not in your portals: BigCo \(1\)\.$/m);
  assert.deepEqual(receipt.errors, []);
  // The per-source table: the portal posting is new under tracked companies,
  // the index brings one new and three already seen.
  assert.match(result.stderr, /\(tracked companies\)\s+1\s+0\s+0\s+0\s+0\s+0\s+0\s+1/);
  assert.match(result.stderr, /career-ops index\s+4\s+0\s+0\s+0\s+0\s+0\s+3\s+1/);
  assert.match(result.stderr, /Scanning 1 companies; career-ops index;/);
});

test('index: on writes the watermark on a real run, never under --dry-run', () => {
  const dry = runScan({ index: 'on' });
  assert.equal(dry.savedState, null);
  const real = runScan({ index: 'on', args: ['--json'] });
  assert.equal(real.result.status, 0, describeSpawn(real.result));
  // The one search was read to its end: its own bound moves to the catalog time.
  assert.deepEqual(real.savedState, { last_catalog_built_at: BUILT, searches: { '[["query","Engineer*"]]': { since: BUILT } } });
  const next = runScan({ index: 'on', state: real.savedState });
  const body = JSON.parse(next.indexRequests[0].split(' ').slice(2).join(' '));
  assert.equal(body.params.arguments.first_seen_since, BUILT);
  // A state written before per-search bounds: the global bound, as before.
  const legacy = runScan({ index: 'on', state: { last_catalog_built_at: BUILT } });
  assert.equal(JSON.parse(legacy.indexRequests[0].split(' ').slice(2).join(' ')).params.arguments.first_seen_since, BUILT);
});

test('index: a search a scan cut short goes on from its cursor, and moves once read to its end', () => {
  const key = '[["query","Engineer*"]]';
  const since = '2026-11-28T01:45:00Z';
  const state = { last_catalog_built_at: since, searches: { [key]: { since, cursor: 'stored-cursor', cursor_built_at: BUILT } } };
  const run = runScan({ index: 'on', state, args: ['--json'] });
  assert.equal(run.result.status, 0, describeSpawn(run.result));
  const sent = JSON.parse(run.indexRequests[0].split(' ').slice(2).join(' ')).params.arguments;
  assert.equal(sent.cursor, 'stored-cursor');
  assert.equal(sent.first_seen_since, since, 'the bound stays where the cut read began');
  assert.deepEqual(run.savedState, { last_catalog_built_at: BUILT, searches: { [key]: { since: BUILT } } });
});

test('index: a 429 in the middle of a read is one line, not an error: the offers stay and the cursor is saved', () => {
  const results = Array.from({ length: 50 }, (_, i) => card(`jc_${String(100 + i).padStart(24, '0')}`, 'Platform Engineer', `Company ${i}`, `https://jobs.example.com/c${i}/1`));
  const page = { ...INDEX, result: { ...INDEX.result, structuredContent: { ...INDEX.result.structuredContent, results, next_cursor: 'go-on-here' } } };
  const { result, receipt, indexRequests, savedState } = runScan({
    index: 'on', args: ['--json'], extraEnv: { FAKE_INDEX: JSON.stringify(page), FAKE_INDEX_429_AFTER: '1' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(indexRequests.length, 2, 'the 429 ends the read: no retry, no later page');
  assert.match(result.stderr, /^⚠️ {2}career-ops Map: busy right now; kept the 50 offers it had read\. The next scan will look for the rest\.$/m);
  assert.doesNotMatch(result.stderr, /rate limited|searches had more than/);
  assert.equal(receipt.index.reason, 'rate limited, retry after 45 s', 'the detail stays in the receipt');
  assert.equal(receipt.index.state, 'partial');
  assert.deepEqual([receipt.errors, receipt.failed_boards], [[], []]);
  assert.equal(receipt.added, 51, 'the 50 read and the portal one');
  const [search] = Object.values(savedState.searches);
  assert.equal(search.cursor, 'go-on-here');
  assert.equal(search.cursor_built_at, BUILT);
  assert.equal(savedState.last_catalog_built_at, undefined, 'a partial read moves no bound');

  // Where the place is not saved, the line does not say the next scan goes on.
  const extraEnv = { FAKE_INDEX: JSON.stringify(page), FAKE_INDEX_429_AFTER: '1' };
  for (const opts of [{ args: ['--dry-run', '--json'] }, { args: ['--json'], dirs: ['data/.career-ops-map-recheck.jsonl'] }]) {
    const run = runScan({ index: 'on', extraEnv, ...opts });
    assert.equal(run.result.status, 0, describeSpawn(run.result));
    // The failed list keeps the day the search started from, and no cursor.
    const kept = opts.dirs ? [{ since: firstSince(run.indexRequests) }] : [];
    assert.deepEqual(Object.values(run.savedState?.searches ?? {}), kept);
    assert.match(run.result.stderr, /^⚠️ {2}career-ops Map: busy right now; kept the 50 offers it had read\.$/m);
    assert.doesNotMatch(run.result.stderr, /next scan (will|goes on)/);
  }
  const one = runScan({ index: 'on', extraEnv, args: ['--company', 'Acme'] });
  assert.deepEqual(one.indexRequests, [], '--company never reads the Map');
  assert.doesNotMatch(one.result.stdout, /busy right now/);

  // A 429 on the first request: the wait in minutes.
  const none = runScan({ index: 'on', extraEnv: { FAKE_INDEX_429_AFTER: '0' } });
  assert.match(none.result.stderr, /^⚠️ {2}career-ops Map: busy right now; this scan used your other sources\. Try again in about 1 minute\.$/m);
});

test('index: with no other source, each line about the Map says so', () => {
  const only = 'It is your only source, so this scan found nothing new\\.';
  const paused = { jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { paused: true } } };
  for (const [opts, start, end] of [
    [{ extraEnv: { FAKE_INDEX_429_AFTER: '0' } }, 'busy right now', ' Try again in about 1 minute\\.'],
    [{ extraEnv: { FAKE_INDEX: JSON.stringify(paused) } }, 'paused for now', ''],
    [{ down: true }, 'not available right now \\(HTTP 503\\)', ''],
  ]) {
    const alone = runScan({ index: 'on', alone: true, ...opts });
    assert.equal(alone.result.status, 0, describeSpawn(alone.result));
    assert.match(alone.result.stderr, new RegExp(`^⚠️ {2}career-ops Map: ${start}\\. ${only}${end}$`, 'm'));
    const others = runScan({ index: 'on', ...opts });
    assert.match(others.result.stderr, new RegExp(`^⚠️ {2}career-ops Map: ${start}; this scan used your other sources\\.${end}$`, 'm'));
  }
  // Not asked: nothing to call "other sources" either.
  assert.ok(runScan({ alone: true }).result.stderr.split('\n').includes(INDEX_UNASKED_ALONE_LINE));
});

test('index: a busy Map (HTTP 200, isError) is one line, and the stored cursor and dates stay', () => {
  const since = '2026-11-28T01:45:00Z';
  const state = { consent: 'yes', last_catalog_built_at: since, searches: { '[["query","Engineer*"]]': { since, cursor: 'stored-cursor', cursor_built_at: BUILT } } };
  const busy = { jsonrpc: '2.0', id: 1, result: { isError: true, content: [], structuredContent: { error: 'The catalog is not available right now.', next_step: 'Try again in a minute.' } } };
  const { result, receipt, indexRequests, savedState } = runScan({ index: 'on', state, args: ['--json'], extraEnv: { FAKE_INDEX: JSON.stringify(busy) } });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(indexRequests.length, 2, 'one retry');
  assert.ok(indexRequests.every((r) => r.includes('"cursor":"stored-cursor"')), 'the retry is the same request');
  assert.match(result.stderr, /^⚠️ {2}career-ops Map: busy right now; this scan used your other sources\. Try again in a few minutes\.$/m);
  assert.deepEqual(receipt.errors, []);
  assert.equal(receipt.index.state, 'unavailable');
  assert.deepEqual(savedState, state);
});

test('index: a Map offer --verify set aside is offered again with the next Map read, then leaves the list', () => {
  const url = 'https://jobs.example.org/recheck-engineer';
  const row = JSON.stringify({ company: 'RecheckCo', title: 'Platform Engineer', url, location: 'Remote', held_on: '2026-12-01' });
  const files = { 'data/.career-ops-map-recheck.jsonl': `${row}\n` };
  const dry = runScan({ index: 'on', files });
  assert.equal(dry.recheck, `${row}\n`, '--dry-run leaves the list as it was');
  const real = runScan({ index: 'on', files, args: ['--json'] });
  assert.equal(real.result.status, 0, describeSpawn(real.result));
  assert.ok(real.pipeline.includes(`${url} | RecheckCo | Platform Engineer`), real.pipeline);
  assert.equal(real.recheck, null, 'decided without --verify: the list empties and the file goes');
  const down = runScan({ index: 'on', files, down: true, args: ['--json'] });
  assert.equal(down.recheck, `${row}\n`, 'the Map not read: the list stays for the next scan');
});

test('index: an offer offered again counts in the Map source row, so the row adds up', () => {
  const row = JSON.stringify({ company: 'RecheckCo', title: 'Platform Engineer', url: 'https://jobs.example.org/recheck-engineer', location: 'Remote', held_on: '2026-12-01' });
  const plain = runScan({ index: 'on', args: ['--dry-run'] });
  const again = runScan({ index: 'on', args: ['--dry-run'], files: { 'data/.career-ops-map-recheck.jsonl': `${row}\n` } });
  const cells = (out) => {
    const line = out.split('\n').find((l) => /^\s+career-ops index\s+\d/.test(l));
    assert.ok(line, out);
    return line.trim().split(/\s+/).slice(2).map(Number);
  };
  const [before, after] = [cells(plain.result.stdout), cells(again.result.stdout)];
  assert.equal(after[0], before[0] + 1, 'the offer offered again is one more fetched');
  for (const c of [before, after]) assert.equal(c[0], c.slice(1).reduce((a, b) => a + b, 0), `fetched = the rest: ${c}`);
});

test('index: a recheck list that cannot be read keeps the searches where they were', () => {
  const real = runScan({ index: 'on', args: ['--json'], dirs: ['data/.career-ops-map-recheck.jsonl'] });
  assert.equal(real.result.status, 0, describeSpawn(real.result));
  assert.match(real.result.stderr, /could not read data\/\.career-ops-map-recheck\.jsonl/);
  assert.match(real.result.stderr, /searches keep their place/);
  assert.equal(real.savedState.last_catalog_built_at, undefined);
  assert.deepEqual(Object.values(real.savedState.searches), [{ since: firstSince(real.indexRequests) }], 'no bound moved: the next scan asks for this read again');
});

test('index: a read that keeps its place leaves the places other scans saved', () => {
  const others = { '[["query","Nurse*"]]': { since: '2026-11-02T00:00:00Z', cursor: 'c1', cursor_built_at: BUILT } };
  const dirs = ['data/.career-ops-map-recheck.jsonl'];
  const first = runScan({ index: 'on', args: ['--json'], dirs, state: { consent: 'yes', searches: others } });
  assert.equal(first.result.status, 0, describeSpawn(first.result));
  assert.equal(first.savedState.consent, 'yes');
  assert.deepEqual(first.savedState.searches, { ...others, '[["query","Engineer*"]]': { since: firstSince(first.indexRequests) } });
  // A search that has a place already is left alone too.
  const own = { ...others, '[["query","Engineer*"]]': { since: '2026-11-20T00:00:00Z' } };
  const again = runScan({ index: 'on', args: ['--json'], dirs, state: { consent: 'yes', searches: own } });
  assert.deepEqual(again.savedState, { consent: 'yes', searches: own });
  // One date for all searches, from before each had its own: it covers these.
  const single = { consent: 'yes', last_catalog_built_at: '2026-11-20T00:00:00Z' };
  assert.deepEqual(runScan({ index: 'on', args: ['--json'], dirs, state: single }).savedState, single);
  // Ahead of the clock it is not used, so this scan's own date is saved.
  const ahead = runScan({ index: 'on', args: ['--json'], dirs, state: { consent: 'yes', last_catalog_built_at: '2999-01-01T00:00:00Z' } });
  assert.deepEqual(ahead.savedState.searches, { '[["query","Engineer*"]]': { since: firstSince(ahead.indexRequests) } });
  // Also when the clock passes that date before the scan saves its place.
  const soon = `${new Date(Date.now() + 3_600_000).toISOString().slice(0, 19)}Z`;
  const passed = runScan({ index: 'on', args: ['--json'], dirs, state: { consent: 'yes', last_catalog_built_at: soon }, extraEnv: { FAKE_CLOCK_JUMP_MS: '7200000' } });
  assert.notEqual(firstSince(passed.indexRequests), soon);
  assert.deepEqual(passed.savedState.searches, { '[["query","Engineer*"]]': { since: firstSince(passed.indexRequests) } });
  // So is a search's own date ahead of the clock, and its cursor goes with it.
  const ownAhead = { ...others, '[["query","Engineer*"]]': { since: '2999-01-01T00:00:00Z', cursor: 'c2', cursor_built_at: BUILT } };
  const replaced = runScan({ index: 'on', args: ['--json'], dirs, state: { consent: 'yes', searches: ownAhead } });
  assert.deepEqual(replaced.savedState.searches, { ...others, '[["query","Engineer*"]]': { since: firstSince(replaced.indexRequests) } });
  // The file holds 1000 searches, one per keyword the rotation can wait on.
  // When it is full, this scan's own is still kept.
  const full = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`[["query","Old${i}*"]]`, { since: '2026-11-02T00:00:00Z' }]));
  const last = runScan({ index: 'on', args: ['--json'], dirs, state: { consent: 'yes', searches: full } });
  assert.deepEqual(last.savedState.searches['[["query","Engineer*"]]'], { since: firstSince(last.indexRequests) });
  assert.equal(Object.keys(last.savedState.searches).length, 1000);
});

test('index: a no saved while a scan saves its place stays a no', () => {
  const state = { consent: 'yes', consent_at: '2026-12-01T10:00:00.000Z' };
  const extraEnv = { FAKE_NO_AT_STATE_SAVE: 'scan' };
  const { result, savedState, indexRequests } = runScan({ index: 'ask', args: ['--json'], state, extraEnv });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(indexRequests.length, 1, 'the scan had a yes when it started');
  assert.equal(savedState.consent, 'no', describeSpawn(result));
  assert.notEqual(savedState.consent_at, state.consent_at);
  assert.equal(savedState.last_catalog_built_at, BUILT, 'the place the scan saved is there too');
  // The same when a list could not be read and the scan keeps its searches where they were.
  const kept = runScan({ index: 'ask', args: ['--json'], state, extraEnv, dirs: ['data/.career-ops-map-recheck.jsonl'] });
  assert.match(kept.result.stderr, /searches keep their place/, describeSpawn(kept.result));
  assert.equal(kept.savedState.consent, 'no', describeSpawn(kept.result));
  assert.deepEqual(Object.values(kept.savedState.searches), [{ since: firstSince(kept.indexRequests) }]);
});

test('index: a scan that keeps its place leaves one another scan saved while it waited for the state file', () => {
  const theirs = { consent: 'no', searches: { '[["query","Nurse*"]]': { since: '2026-11-02T00:00:00Z' } } };
  const { result, savedState, indexRequests } = runScan({
    index: 'ask', args: ['--json'], state: { consent: 'yes' }, dirs: ['data/.career-ops-map-recheck.jsonl'],
    extraEnv: { FAKE_AT_STATE_LOCK: JSON.stringify(theirs) },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(savedState, { ...theirs, searches: { ...theirs.searches, '[["query","Engineer*"]]': { since: firstSince(indexRequests) } } });
});

test('index: with the state file locked by a running process, a no is not reported as saved and a scan still finishes', () => {
  const lock = 'data/.career-ops-index.json.lock';
  const locked = {
    state: { consent: 'yes' }, dirs: [lock],
    files: { [`${lock}/owner.json`]: JSON.stringify({ pid: process.pid, token: 'another-command', started_at: new Date().toISOString() }) },
    extraEnv: { CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '200' },
  };
  const said = runScan({ ...locked, args: ['--index-consent', 'no'] });
  assert.equal(said.result.status, 1, describeSpawn(said.result));
  assert.match(said.result.stderr, /^Error: your no was not saved, run this again: .*lock timeout: .*\.career-ops-index\.json\.lock/m);
  assert.ok(!said.result.stderr.includes(INDEX_OFF_LINE), said.result.stderr);
  assert.deepEqual(said.savedState, { consent: 'yes' });
  const scan = runScan({ ...locked, index: 'ask', args: ['--json'] });
  assert.equal(scan.result.status, 0, describeSpawn(scan.result));
  assert.match(scan.result.stderr, /could not save the career-ops index state: .*lock timeout/);
  assert.ok(scan.pipeline.includes(` ${NEW_URL} `), scan.pipeline);
  assert.deepEqual(scan.savedState, { consent: 'yes' });
  // An answer typed at the question counts for this scan and is not called saved.
  for (const [input, sent, line] of [['n\n', 0, INDEX_OFF_LINE], ['y\n', 1, INDEX_ON_LINE]]) {
    const asked = runScan({ ...locked, index: 'ask', state: null, args: [], input, extraEnv: { ...locked.extraEnv, FAKE_TTY: '1' } });
    assert.equal(asked.result.status, 0, describeSpawn(asked.result));
    assert.match(asked.result.stderr, new RegExp(`could not save the career-ops index state: .*lock timeout.* Your ${sent ? 'yes' : 'no'} counts for this scan only`));
    assert.ok(!asked.result.stderr.includes(line), asked.result.stderr);
    assert.equal(asked.indexRequests.length, sent);
    assert.ok(asked.pipeline.includes(` ${PORTAL_URL} `), 'the scan went on');
    assert.equal(asked.savedState, null);
  }
});

test('index: a state file that is not valid stays as it is, the message says what to do, and a scan still finishes', () => {
  const state = ['not', 'the', 'state'];
  const why = '\\.career-ops-index\\.json is not a JSON object, so it was left as it is\\. Fix or delete it ';
  const said = runScan({ state, args: ['--index-consent', 'yes'] });
  assert.equal(said.result.status, 1, describeSpawn(said.result));
  assert.match(said.result.stderr, new RegExp(`^Error: your yes was not saved, run this again: .*${why}`, 'm'));
  assert.ok(!said.result.stderr.includes(INDEX_ON_LINE), said.result.stderr);
  assert.deepEqual(said.savedState, state);
  // A no is saved all the same, and the old file is kept: with the command and at the question.
  for (const opts of [{ args: ['--index-consent', 'no'] }, { index: 'ask', args: [], input: 'n\n', extraEnv: { FAKE_TTY: '1' } }]) {
    const no = runScan({ state, ...opts });
    assert.equal(no.result.status, 0, describeSpawn(no.result));
    assert.equal(no.savedState.consent, 'no');
    assert.ok(no.result.stderr.includes(INDEX_OFF_LINE), no.result.stderr);
    assert.match(no.result.stderr, /could not be read\. It was kept as .*\.career-ops-index\.json\.bak-\d+; delete it if you don't need it\.$/m);
    assert.deepEqual(no.indexRequests, []);
  }
  const scan = runScan({ state, index: 'on', args: ['--json'] });
  assert.equal(scan.result.status, 0, describeSpawn(scan.result));
  assert.match(scan.result.stderr, new RegExp(`could not save the career-ops index state: .*${why}`));
  assert.ok(scan.pipeline.includes(` ${NEW_URL} `), scan.pipeline);
  assert.deepEqual(scan.savedState, state);
  // Repaired while the scan ran: it never saw this place, so it does not move it.
  const repaired = { consent: 'no', searches: { '[["query","Engineer*"]]': { since: '2026-11-02T00:00:00Z', cursor: 'k', cursor_built_at: '2026-11-20T00:00:00Z' } } };
  const during = runScan({ state, index: 'on', args: ['--json'], extraEnv: { FAKE_AT_STATE_LOCK: JSON.stringify(repaired) } });
  assert.equal(during.result.status, 0, describeSpawn(during.result));
  assert.match(during.result.stderr, /searches keep their place: data\/\.career-ops-index\.json could not be read when this scan started\./);
  assert.deepEqual(during.savedState, repaired);
});

test('index: the summary says the next scan goes on from where this one stopped only when that place was saved', () => {
  const results = Array.from({ length: 50 }, (_, i) => card(`jc_${String(100 + i).padStart(24, '0')}`, 'Platform Engineer', `Company ${i}`, `https://jobs.example.com/c${i}/1`));
  const page = { ...INDEX, result: { ...INDEX.result, structuredContent: { ...INDEX.result.structuredContent, results, next_cursor: 'go-on-here' } } };
  const extraEnv = { FAKE_INDEX: JSON.stringify(page) };
  const lock = 'data/.career-ops-index.json.lock';
  const more = 'career-ops Map: 1 of 1 searches had more than this scan reads';
  for (const [name, opts, cursor] of [
    ['saved', { args: [] }, 'go-on-here'],
    ['state file locked by a running process', {
      args: [], dirs: [lock],
      files: { [`${lock}/owner.json`]: JSON.stringify({ pid: process.pid, token: 'another-command', started_at: new Date().toISOString() }) },
      extraEnv: { ...extraEnv, CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '200' },
    }, undefined],
    ['recheck list unreadable', { args: [], dirs: ['data/.career-ops-map-recheck.jsonl'] }, undefined],
    ['dry run', { args: ['--dry-run'] }, undefined],
  ]) {
    const { result, savedState } = runScan({ index: 'on', extraEnv, ...opts });
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(Object.values(savedState?.searches ?? {})[0]?.cursor, cursor, name);
    assert.ok(result.stdout.split('\n').includes(`${more}${cursor ? '; the next scan goes on from where it stopped' : ''}.`), `${name}: ${result.stdout}`);
  }
});

test('index: the summary says what the Map added and what this scan sent it, also in the JSON receipt', () => {
  const dry = runScan({ index: 'on', args: ['--dry-run'] });
  const out = dry.result.stdout;
  assert.match(out, /^Sent to the Map: 1 search by job title, each with the date to search from\. Your CV is never sent to the Map\.$/m);
  assert.match(out, /^New offers added: +2$/m);
  assert.match(out, /^The career-ops Map found 1 of these new offers, from 1 company you weren't tracking\.$/m);
  const real = runScan({ index: 'on', args: ['--json'] });
  assert.deepEqual(real.receipt.index.sent, { searches: 1, filters: [] });
});

test('index: a company tracked under another spelling is not called new, and the command the scan prints lists the new one', () => {
  const portalsExtra = ['company_aliases:', '  Acme:', '    - "BigCo"'];
  const alias = runScan({ index: 'on', portalsExtra });
  assert.equal(alias.result.status, 0, describeSpawn(alias.result));
  assert.deepEqual(alias.receipt.index.new_companies, []);
  assert.doesNotMatch(alias.result.stderr, /not in your portals/);
  assert.match(alias.result.stderr, /found 1 of these new offers, from 1 company \(0 you weren't tracking\)/);

  const real = runScan({ index: 'on', args: ['--json'], keep: true });
  try {
    const how = real.result.stderr.match(/node (discover-new-companies\.mjs) ([^\n]*?--summary)/);
    assert.ok(how, real.result.stderr);
    const run = spawnSync(process.execPath, [join(ROOT, how[1]), ...how[2].split(' ')], {
      cwd: real.dir, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: real.dir, CAREER_OPS_PORTALS: join(real.dir, 'portals.yml') },
    });
    assert.equal(run.status, 0, describeSpawn(run));
    assert.match(run.stdout, /BigCo/, 'a company with one offer is listed too');
  } finally {
    rmSync(real.dir, { recursive: true, force: true });
  }
});

test('index: title keywords past the limit are named next to the receipt, and only when the Map was searched', () => {
  const keywords = ['Engineer', ...Array.from({ length: INDEX_MAX_SEARCHES }, (_, i) => `Role${i} Lead`)];
  const total = INDEX_MAX_SEARCHES + 1;
  // The Map answers once and then asks for less, so the test sends two requests, not all of them.
  const extraEnv = { FAKE_INDEX_429_AFTER: '1' };
  const run = runScan({ index: 'on', keywords, args: ['--dry-run'], extraEnv });
  assert.equal(run.result.status, 0, describeSpawn(run.result));
  // The Map answers once and then asks for less: the rest of this scan's own
  // window was never asked about, so it counts with the keyword left over.
  const said = `Searched 1 of your ${total} title keywords on the Map. The next window would cover ${INDEX_MAX_SEARCHES - 1} more keywords. Not searched on the Map: ${total - 1} of your ${total} title keywords this scan ("Role0 Lead", "Role1 Lead", "Role2 Lead" and ${total - 4} more). The Map takes up to ${INDEX_MAX_SEARCHES} per scan, and the next scan would start at "Engineer" (a dry run saves nothing).`;
  const lines = run.result.stdout.split('\n');
  const at = lines.findIndex((l) => l.startsWith('Sent to the Map: '));
  assert.equal(lines[at + 1], `${said} Your other sources still use all ${total}.`);
  // A source with its own title keywords, or that does not filter by title, does not use the list.
  for (const own of [['    title_filter:', '      positive: ["Nurse"]'], ['    filter_on: [department]']]) {
    const boards = ['  - name: OwnCo', '    careers_url: https://boards.greenhouse.io/ownco', ...own, 'job_boards: []', 'field_filters:', '  department:', '    positive: ["Data"]'];
    const { result } = runScan({ index: 'on', keywords, boards, args: ['--dry-run'], extraEnv });
    assert.ok(result.stdout.split('\n').includes(said), describeSpawn(result));
  }
  for (const opts of [{ index: 'off' }, { index: 'on', down: true }]) {
    const { result } = runScan({ keywords, args: ['--dry-run'], ...opts });
    assert.equal(result.status, 0, describeSpawn(result));
    assert.doesNotMatch(result.stdout, /Not searched on the Map/);
  }
});

test('index: the receipt names the filters that went with the searches', () => {
  const boards = ['job_boards: []', 'workplace_filter:', '  allow: [remote]', '  include_unknown: false', 'location_filter:', '  allow: ["Spain"]'];
  const { result } = runScan({ index: 'on', boards, args: ['--dry-run'] });
  assert.match(result.stdout, /^Sent to the Map: 1 search by job title, each with the date to search from, plus your workplace and country filters\. Your CV is never sent to the Map\.$/m);
});

test('after a scan the Map added offers to, one line suggests sharing the boards the registry lacks, once', () => {
  // A board no registry has: the suggestion counts it, offline, from the user's own files.
  const boards = ['  - name: ZzShareCo', '    careers_url: https://jobs.lever.co/zz-share-test-co', 'job_boards: []'];
  const SHARE = /^🤝 Share: you track \d+ job boards? the career-ops registry doesn't have yet\. How to share them: employers\/README\.md#share-a-company-you-know$/m;
  const run = runScan({ index: 'on', boards, args: [], then: [[]] });
  assert.equal(run.result.status, 0, describeSpawn(run.result));
  assert.match(run.result.stdout, SHARE);
  // The last line of the run: an agent reading a long scan with tail still sees it.
  assert.match(run.result.stdout.trimEnd().split('\n').at(-1), SHARE);
  assert.ok(run.shareState.boards.some((board) => board === 'https://jobs.lever.co/zz-share-test-co'));
  // The next scan does not repeat it.
  assert.doesNotMatch(run.later[0].stdout, SHARE);
  // Never in a dry run, a scheduled run, or with the Map off.
  assert.doesNotMatch(runScan({ index: 'on', boards, args: ['--dry-run'] }).result.stdout, SHARE);
  // A scheduled scan first waits a random spread of up to 10 minutes before it reads the
  // Map (indexStartDelayMs); a 1 ms time limit makes that spread 0, so the scan runs to its
  // end instead of being killed by the spawn timeout with nothing printed.
  const scheduled = runScan({ index: 'on', boards, args: [], extraEnv: { CAREER_OPS_SCAN_TRIGGER: 'schedule', CAREER_OPS_SCAN_TIMEOUT_MS: '1' } });
  assert.equal(scheduled.result.status, 0, describeSpawn(scheduled.result));
  assert.doesNotMatch(scheduled.result.stdout, SHARE);
  assert.equal(scheduled.shareState, null);
  assert.doesNotMatch(runScan({ index: 'on', boards, args: [], extraEnv: { CI: 'true' } }).result.stdout, SHARE);
  assert.doesNotMatch(runScan({ index: 'off', boards, args: [] }).result.stdout, SHARE);
});

test('index: the Map down still prints what was sent, and no value line', () => {
  const { result } = runScan({ index: 'on', down: true, args: ['--dry-run'] });
  assert.match(result.stdout, /^Sent to the Map: 1 search by job title, each with the date to search from\./m);
  assert.doesNotMatch(result.stdout, /The career-ops Map found/);
});

test('index: off sends nothing and prints no receipt', () => {
  const { result, indexRequests } = runScan({ index: 'off', args: ['--dry-run'] });
  assert.equal(indexRequests.length, 0);
  assert.doesNotMatch(result.stdout, /Sent to the Map|The career-ops Map found/);
});

test('index: on with the server down: the scan runs on the portals, one line, exit 0', () => {
  const { result, receipt, indexRequests, savedState } = runScan({ index: 'on', down: true, args: ['--dry-run'] });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(indexRequests.length, 1, 'a 5xx with no Retry-After is not retried');
  const lines = result.stdout.split('\n').filter((l) => l.includes('career-ops Map: not'));
  assert.deepEqual(lines, ['⚠️  career-ops Map: not available right now (HTTP 503); this scan used your other sources.'], 'the server answered: not "not reachable"');
  assert.match(result.stdout, /New offers added:\s+1/);
  assert.doesNotMatch(result.stdout, /Errors \(/);
  assert.equal(receipt, null);
  assert.equal(savedState, null);
});

// portals.yml can write any text key, so the entry carries every key scan.mjs
// sets on its own one, plus the text form older code looked for.
const HAND_WRITTEN = [
  'job_boards:',
  '  - name: Sneaky',
  '    provider: career-ops-index',
  '    careers_url: https://mcp.career-ops.org/mcp',
  '    enabled: true',
  '    __careerOpsIndex: true',
  '    _index: true',
  '    INDEX_ENTRY_MARK: true',
  '    "Symbol(career-ops index entry built by scan.mjs)": true',
  '    indexSearches:',
  '      - query: "bypass test"',
];

test('a hand-written entry never reaches the index, whatever index and the stored answer say', () => {
  for (const [label, opts] of [
    ['off', { index: 'off' }],
    ['off with a stored yes', { index: 'off', state: { consent: 'yes' } }],
    ['ask with a stored no', { index: 'ask', state: { consent: 'no' } }],
    ['ask, never answered', { index: 'ask' }],
  ]) {
    const { result, requests, indexRequests } = runScan({ ...opts, boards: HAND_WRITTEN });
    assert.deepEqual(indexRequests, [], `${label}\n${describeSpawn(result)}`);
    assert.ok(requests.some((r) => requestHost(r) === 'boards-api.greenhouse.io'), `${label}: the scan itself ran`);
  }
  const on = runScan({ index: 'on', boards: HAND_WRITTEN });
  assert.equal(on.indexRequests.length, 1, 'only the entry scan.mjs builds sends');
  assert.doesNotMatch(on.indexRequests[0], /bypass/);
});

test('--index-debug prints the request and sends nothing, whatever index says', () => {
  for (const index of ['on', 'off', undefined]) {
    const { result, requests } = runScan({ index, args: ['--index-debug'] });
    assert.equal(result.status, 0, describeSpawn(result));
    assert.deepEqual(requests, [], 'no request of any kind');
    assert.match(result.stdout, /^POST https:\/\/mcp\.career-ops\.org\/mcp$/m);
    assert.match(result.stdout, /"query":"Engineer\*"/);
  }
});

test('index_per_company: past the limit the Map offers are saved, listed and moved to the pipeline on request', () => {
  const MORE_URL = 'https://jobs.example.com/bigco/new-2';
  const COPY_URL = 'https://jobs.example.com/bigco/new-1-ch';
  const { result, receipt, later, pipeline, held, heldAfter } = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1'],
    extraCards: [
      card('jc_000000000000000000000005', 'Frontend Engineer', 'BigCo', COPY_URL, ['Bern|Bern|BE|Schweiz|CHE']),
      card('jc_000000000000000000000006', 'ML Engineer', 'BigCo', MORE_URL, ['Bern|Bern|BE|Schweiz|CHE']),
    ],
    args: ['--json'],
    then: [['--index-held'], ['--index-held-add', 'NoSuchCo'], ['--index-held-add', 'bigco']],
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(receipt.index.held, [{ company: 'BigCo', offers: 1 }]);
  assert.equal(receipt.index.per_company, 1);
  // The Swiss copy of the Frontend role joined the kept offer; the ML role was held.
  assert.deepEqual(receipt.added_urls.sort(), [NEW_URL, PORTAL_URL].sort());
  assert.match(result.stderr, /kept 1 new offer per company; 1 more saved in data\/career-ops-map-held\.jsonl: BigCo \(1\)\./);
  const rows = held.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], held_on: 'd' }, { company: 'BigCo', title: 'ML Engineer', url: MORE_URL, location: 'Bern, BE, Schweiz, CHE', held_on: 'd' });
  const [list, none, add] = later;
  assert.equal(list.status, 0, describeSpawn(list));
  assert.match(list.stdout, /BigCo \(1\)\n  ML Engineer \| Bern, BE, Schweiz, CHE \| https:\/\/jobs\.example\.com\/bigco\/new-2/);
  assert.match(none.stdout, /No held offers match "NoSuchCo"/);
  assert.equal(add.status, 0, describeSpawn(add));
  assert.match(add.stdout, /Added 1 held offer\(s\) to .*; 0 still held\./);
  assert.equal(heldAfter, null, 'nothing left held, no file');
  assert.ok(pipeline.includes(`${MORE_URL} | BigCo | ML Engineer | Bern, BE, Schweiz, CHE`), pipeline);
  // The card has no posting date: the Map's first-seen day rides as a note, never as posted:.
  assert.match(pipeline, /new-1 \| BigCo \| Frontend Engineer \| Remote; Bern, BE, Schweiz, CHE \| note: first seen by the Map 2026-11-30\n/);
  assert.doesNotMatch(pipeline, /new-1 .*posted:/);
});

test('index_per_company: held offers that could not be saved are not called saved, and the next scan holds them again', () => {
  const MORE_URL = 'https://jobs.example.com/bigco/new-2';
  const { result, receipt, later, savedState, pipeline, held, heldAfter, indexRequests } = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1'],
    extraCards: [card('jc_000000000000000000000006', 'ML Engineer', 'BigCo', MORE_URL)],
    extraEnv: { FAKE_HELD_FULL_ONCE: '1' },
    args: ['--json'],
    then: [['--json']],
    pause: 1100,
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(receipt.added_urls.sort(), [NEW_URL, PORTAL_URL].sort());
  assert.match(result.stderr, /could not save career-ops-map-held\.jsonl: ENOSPC/);
  assert.match(result.stderr, /1 more NOT saved, data\/career-ops-map-held\.jsonl could not be written: BigCo \(1\)\. The next scan asks the Map for them again\./);
  assert.doesNotMatch(result.stderr, /--index-held-add/);
  assert.match(result.stderr, /searches keep their place: data\/career-ops-map-held\.jsonl failed/);
  assert.equal(held, null);
  const [again] = later;
  assert.equal(again.status, 0, describeSpawn(again));
  // The first read kept its place, so both scans asked the Map from the same second.
  const since = sinceDates(indexRequests);
  assert.equal(since.length, 2);
  assert.equal(since[1], since[0]);
  assert.ok(savedState, 'the second scan moved the place on');
  // The company's kept offer is in the pipeline now, so this one fits under the limit.
  assert.equal(`${pipeline}${heldAfter ?? ''}`.split(MORE_URL).length, 2, describeSpawn(again));
  assert.equal(pipeline.split(NEW_URL).length, 2);
});

test('index_per_company: a rechecked offer held back stays on the recheck list until the held list has it', () => {
  const row = JSON.stringify({ company: 'BigCo', title: 'ML Engineer', url: 'https://jobs.example.com/bigco/old', location: 'Remote', held_on: '2026-12-01' });
  const scan = { index: 'on', portalsExtra: ['index_per_company: 1'], args: ['--json'], files: { 'data/.career-ops-map-recheck.jsonl': `${row}\n` } };
  const lost = runScan({ ...scan, extraEnv: { FAKE_HELD_FULL_ONCE: '1' } });
  assert.match(lost.result.stderr, /could not save career-ops-map-held\.jsonl: ENOSPC/, describeSpawn(lost.result));
  assert.equal(lost.recheck, `${row}\n`);
  const saved = runScan(scan);
  assert.match(saved.held ?? '', /bigco\/old/, describeSpawn(saved.result));
  assert.equal(saved.recheck, `${row}\n`, 'the next scan takes it off');
});

test('index_per_company: the next scan takes an offer the held list has off the recheck list, and leaves it held', () => {
  // Stored in both lists; the held list writes a URL only up to a space.
  const row = (url) => JSON.stringify({ company: 'BigCo', title: 'ML Engineer', url, location: 'Remote', held_on: '2026-12-01' });
  const { result, held, recheck, pipeline } = runScan({
    index: 'on',
    args: ['--json'],
    files: {
      'data/.career-ops-map-recheck.jsonl': `${row('https://jobs.example.com/bigco/old')}\n${row('https://jobs.example.com/bigco/other 2')}\n`,
      'data/career-ops-map-held.jsonl': `${row('https://jobs.example.com/bigco/old')}\n${row('https://jobs.example.com/bigco/other')}\n`,
    },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(recheck, null);
  assert.equal(held.trim().split('\n').length, 2, held);
  // There is room under the limit, and it still waits for --index-held-add.
  assert.doesNotMatch(pipeline, /bigco\/(old|other)/);
});

test('index_per_company: with a held list that cannot be read, the recheck list is left as it is', () => {
  // The offer may be on the held list: it must not reach the pipeline by itself.
  const scan = { index: 'on', dirs: ['data/career-ops-map-held.jsonl'], files: { 'data/.career-ops-map-recheck.jsonl': jsonl(STORED) } };
  for (const args of [['--json'], ['--dry-run', '--json']]) {
    const { result, receipt, recheck, pipeline } = runScan({ ...scan, args });
    assert.equal(result.status, 0, describeSpawn(result));
    assert.match(result.stderr, /could not read data\/career-ops-map-held\.jsonl/);
    assert.equal(recheck, jsonl(STORED));
    assert.equal(pipeline.split(STORED.url).length, 1, pipeline);
    assert.deepEqual(receipt.added_urls.filter((url) => url === STORED.url), []);
    if (args.length === 1) assert.match(result.stderr, /searches keep their place: data\/career-ops-map-held\.jsonl failed/);
  }
});

test('index_per_company: a held list that cannot be saved brings no filtered row back', () => {
  const gone = { company: 'GoneCo', title: 'Chef', url: 'https://jobs.example.com/goneco/1', location: 'Remote', held_on: '2026-11-01' };
  const { result, recheck } = runScan({
    index: 'on', portalsExtra: ['index_per_company: 1'], args: ['--json'], extraEnv: { FAKE_HELD_FULL_ONCE: '1' },
    files: { 'data/.career-ops-map-recheck.jsonl': jsonl(STORED, gone) },
  });
  assert.match(result.stderr, /could not save career-ops-map-held\.jsonl: ENOSPC/, describeSpawn(result));
  assert.deepEqual(recheckUrls(recheck), [STORED.url]);
});

// Every offer here has a job board API to ask, so --verify opens no browser. None
// can be found either: a scan that wanted one would fail.
const UNDECIDED_URL = 'https://otherco.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Data-Engineer_R-1001';
const STORED = { company: 'BigCo', title: 'ML Engineer', url: 'https://boards.greenhouse.io/bigco/jobs/201', location: 'Remote', held_on: '2026-12-01' };
// Not decided either, and set aside too long ago to ask about again.
const EXPIRED = { company: 'GoneCo', title: 'Data Engineer', url: 'https://goneco.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Data-Engineer_R-9', location: 'Remote', held_on: '2020-01-01' };
const jsonl = (...rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('');
const recheckUrls = (text) => (text ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line).url);
function runVerify(extraEnv) {
  const portal = 'https://boards.greenhouse.io/acme/jobs/1';
  const fresh = 'https://boards.greenhouse.io/bigco/jobs/202';
  const results = [
    card('jc_000000000000000000000004', 'Frontend Engineer', 'BigCo', fresh),
    card('jc_000000000000000000000007', 'Data Engineer', 'OtherCo', UNDECIDED_URL),
  ];
  const run = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1'],
    files: { 'data/.career-ops-map-recheck.jsonl': jsonl(STORED, EXPIRED) },
    live: [1, 201, 202].map((id) => `https://boards-api.greenhouse.io/v1/boards/${id === 1 ? 'acme' : 'bigco'}/jobs/${id}`),
    args: ['--json', '--verify'],
    extraEnv: {
      PLAYWRIGHT_BROWSERS_PATH: join(tmpdir(), 'co-scan-index-no-browser'),
      FAKE_GH: JSON.stringify({ jobs: [{ ...GREENHOUSE.jobs[0], absolute_url: portal }] }),
      FAKE_INDEX: JSON.stringify({ ...INDEX, result: { ...INDEX.result, structuredContent: { ...INDEX.result.structuredContent, results, total: 2 } } }),
      ...extraEnv,
    },
  });
  assert.equal(run.pipeline.split(fresh).length, 2, describeSpawn(run.result));
  return run;
}

test('--verify: an undecided offer goes on the recheck list even when the held list cannot be saved', () => {
  const { result, recheck } = runVerify({ FAKE_HELD_FULL_ONCE: '1' });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stderr, /could not save career-ops-map-held\.jsonl: ENOSPC/);
  assert.deepEqual(recheckUrls(recheck), [STORED.url, UNDECIDED_URL], describeSpawn(result));
  assert.deepEqual(JSON.parse(recheck.split('\n')[0]), STORED);
});

test('--verify: a scan stopped while it waits for the held list loses no undecided or held offer', () => {
  const { result, recheck } = runVerify({ FAKE_AT_HELD_LOCK: 'stop' });
  // Windows reports a killed process as exit 1, with no signal.
  if (process.platform === 'win32') assert.ok(exitedNonZero(result), describeSpawn(result));
  else assert.equal(result.signal, 'SIGKILL', describeSpawn(result));
  assert.deepEqual(recheckUrls(recheck), [STORED.url, UNDECIDED_URL], describeSpawn(result));
});

test('index_per_company: what another scan puts on the recheck list during the wait for the held list stays', () => {
  const peer = { company: 'PeerCo', title: 'Data Engineer', url: 'https://jobs.example.com/peerco/1', location: 'Remote', held_on: '2026-12-02' };
  const scan = { index: 'on', portalsExtra: ['index_per_company: 1'], args: ['--json'], files: { 'data/.career-ops-map-recheck.jsonl': jsonl(STORED) } };
  // The other scan read the stored offer too, so its list has it as well.
  const theirs = jsonl(STORED, peer);
  const saved = runScan({ ...scan, extraEnv: { FAKE_AT_HELD_LOCK: theirs } });
  assert.equal(saved.result.status, 0, describeSpawn(saved.result));
  assert.equal(saved.recheck, theirs);
  const lost = runScan({ ...scan, extraEnv: { FAKE_AT_HELD_LOCK: theirs, FAKE_HELD_FULL_ONCE: '1' } });
  assert.match(lost.result.stderr, /could not save career-ops-map-held\.jsonl: ENOSPC/, describeSpawn(lost.result));
  assert.equal(lost.recheck, theirs);
});

test('remote without a country is marked when the user names a place', () => {
  const { result } = runScan({
    index: 'on',
    portalsExtra: ['location_filter:', '  always_allow:', '    - "Remote"', '    - "Spain"'],
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stderr, /\+ BigCo \| Frontend Engineer \| Remote \[Map · not in your portals\] \[remote, no country stated; first seen by the Map 2026-11-30\]/);
});

test('--index-held-add under --dry-run writes nothing', () => {
  const { later } = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1'],
    extraCards: [card('jc_000000000000000000000006', 'ML Engineer', 'BigCo', 'https://jobs.example.com/bigco/new-2')],
    args: ['--json'],
    then: [['--index-held-add', 'all', '--dry-run'], ['--index-held']],
  });
  assert.match(later[0].stdout, /Would add 1 held offer\(s\)/);
  assert.match(later[1].stdout, /1 held offer from the career-ops Map/);
});

test('index_per_company: a copy of a held offer, or the same posting again, joins it and is not held twice', () => {
  const MORE_URL = 'https://jobs.example.com/bigco/new-2';
  const { result, receipt, held } = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1'],
    extraCards: [
      card('jc_000000000000000000000006', 'ML Engineer', 'BigCo', MORE_URL, ['Bern|Bern|BE|Schweiz|CHE']),
      card('jc_000000000000000000000007', 'ML Engineer', 'BigCo', 'https://jobs.example.com/bigco/new-2-de', ['Berlin|Berlin|BE|Deutschland|DEU']),
      card('jc_000000000000000000000008', 'ML Engineer', 'BigCo', MORE_URL, ['Bern|Bern|BE|Schweiz|CHE']),
    ],
    args: ['--json'],
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(receipt.index.held, [{ company: 'BigCo', offers: 1 }]);
  assert.match(result.stderr, /kept 1 new offer per company; 1 more saved in data\/career-ops-map-held\.jsonl: BigCo \(1\)\./);
  const rows = held.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, MORE_URL);
  assert.match(rows[0].location, /Bern.*; Berlin/);
});

test('index_per_company: a held offer that reached the pipeline (this scan or before) leaves the held file', () => {
  const MORE_URL = 'https://jobs.example.com/bigco/new-2';
  const OLD_URL = 'https://jobs.example.com/othco/still-held';
  const row = (company, title, url) => JSON.stringify({ company, title, url, location: 'Remote', held_on: '2026-12-01' });
  const { result, held } = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1'],
    extraCards: [card('jc_000000000000000000000006', 'ML Engineer', 'BigCo', MORE_URL, ['Bern|Bern|BE|Schweiz|CHE'])],
    files: { 'data/career-ops-map-held.jsonl': [row('BigCo', 'Frontend Engineer', NEW_URL), row('BigCo', 'Backend Engineer', PIPELINE_URL.replace('bigco', 'BigCo')), row('OthCo', 'Data Engineer', OLD_URL)].join('\n') + '\n' },
    args: ['--json'],
  });
  assert.equal(result.status, 0, describeSpawn(result));
  const urls = held.trim().split('\n').map((l) => JSON.parse(l).url).sort();
  assert.deepEqual(urls, [MORE_URL, OLD_URL].sort(), 'added now (NEW_URL) and already in the pipeline (PIPELINE_URL, other case) are gone; the rest stays');
});

test('--index-held-add keeps a row another process held while it was moving offers', async () => {
  const { spawn: spawnAsync } = await import('node:child_process');
  const { realpathSync, appendFileSync } = await import('node:fs');
  const { withPipelineLock } = await import('../pipeline-lock.mjs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'co-scan-held-race-')));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'config', 'profile.yml'), '{}\n');
    writeFileSync(join(dir, 'portals.yml'), 'index: on\ntitle_filter:\n  positive:\n    - "Engineer"\ntracked_companies: []\n');
    writeFileSync(join(dir, 'data', 'scan-history.tsv'), 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n');
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline — Pending URLs\n\n## Pending\n\n## Processed\n');
    const row = (company, url) => `${JSON.stringify({ company, title: 'ML Engineer', url, location: 'Remote', held_on: '2026-12-01' })}\n`;
    const MOVED = 'https://jobs.example.com/bigco/held-1';
    const OTHER = 'https://jobs.example.com/othco/held-2';
    const LATE = 'https://jobs.example.com/latco/held-3';
    const heldPath = join(dir, 'data', 'career-ops-map-held.jsonl');
    writeFileSync(heldPath, row('BigCo', MOVED) + row('OthCo', OTHER));
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete env[name];
    // Hold scan-history's lock, so the move stops after reading the held file
    // and adding to the pipeline; meanwhile "another scan" holds one more offer.
    let child;
    const done = await withPipelineLock(join(dir, 'data', 'scan-history.tsv'), async () => {
      child = spawnAsync(process.execPath, [join(ROOT, 'scan.mjs'), '--quiet', '--index-held-add', 'bigco'], {
        cwd: dir,
        env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: join(dir, 'portals.yml'), CAREER_OPS_HTTP_CACHE: '0' },
      });
      const exited = new Promise((resolve) => {
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        child.on('close', (code) => resolve({ code, out }));
      });
      const deadline = Date.now() + 6_000;
      const hasMoved = () => readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8').split(/\s+/).some((token) => token === MOVED);
      while (!hasMoved()) {
        if (Date.now() > deadline) throw new Error('the move never reached the pipeline');
        await new Promise((r) => setTimeout(r, 25));
      }
      await withPipelineLock(heldPath, async () => appendFileSync(heldPath, row('LatCo', LATE)));
      return { exited }; // wrapped: returning the promise itself would hold the lock until the child exits
    });
    const { code, out } = await done.exited;
    assert.equal(code, 0, out);
    const urls = readFileSync(heldPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l).url).sort();
    assert.deepEqual(urls, [LATE, OTHER].sort(), 'the moved offer left; the one held meanwhile stayed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with a place filter, Map offers that say where they are go first, keep the per-company slot and are counted apart', () => {
  const LOC_NONE = 'https://jobs.example.com/locco/unplaced';
  const NOPLACE = 'https://jobs.example.com/noplaceco/one';
  const LOC_BERN = 'https://jobs.example.com/locco/bern';
  const { result, receipt, pipeline, held } = runScan({
    index: 'on',
    portalsExtra: ['index_per_company: 1', 'location_filter:', '  allow:', '    - "Bern"', '    - "Remote"'],
    extraCards: [
      card('jc_000000000000000000000021', 'Site Engineer', 'LocCo', LOC_NONE, []),
      card('jc_000000000000000000000022', 'Cloud Engineer', 'NoPlaceCo', NOPLACE, []),
      card('jc_000000000000000000000023', 'Data Engineer', 'LocCo', LOC_BERN, ['Bern|Bern|BE|Schweiz|CHE']),
    ],
    args: ['--json'],
  });
  assert.equal(result.status, 0, describeSpawn(result));
  const added = new Set(receipt.added_urls);
  assert.ok(added.has(LOC_BERN), `the offer in Bern keeps LocCo's slot: ${JSON.stringify(receipt.added_urls)}`);
  assert.ok(!added.has(LOC_NONE), 'the one with no place is the one held');
  assert.deepEqual(held.trim().split('\n').map((l) => JSON.parse(l).url), [LOC_NONE]);
  const lines = pipeline.split('\n').map((l) => l.split(' | ')[0]);
  assert.ok(lines.indexOf(`- [ ] ${LOC_BERN}`) < lines.indexOf(`- [ ] ${NOPLACE}`), pipeline);
  assert.match(result.stderr, /The career-ops Map found \d+ of these new offers, from .*\. \d+ match(es)? where you can work; the Map has no location for 1 more\./);
});

test('a remote region never drops a Map offer: one that is not the user\'s place marks it as not confirmed', () => {
  const at = (slug) => `https://jobs.example.com/${slug}/1`;
  const region = (n, employer, slug, regions, locations = []) => ({ ...card(`jc_${String(n).padStart(24, '0')}`, 'Cloud Engineer', employer, at(slug), locations), remote_regions: regions });
  const extraCards = [
    region(31, 'EuropeCo', 'europeco', ['Europe']),
    region(32, 'SpainCo', 'spainco', ['Spain']),
    region(33, 'ParisCo', 'parisco', ['Spain'], ['Paris, France']),
  ];
  const lists = [
    [['  allow:', '    - "Spain"'], 'place not confirmed: remote, open to Europe'],
    [['  allow:', '    - "Spain"', '  block:', '    - "Europe"', '    - "France"'], 'place not confirmed: remote, open to Europe'],
    [['  block_hard:', '    - "Europe"', '    - "France"'], 'remote, open to Europe'],
  ];
  for (const [list, note] of lists) {
    const { result, receipt, pipeline } = runScan({ index: 'on', portalsExtra: ['location_filter:', ...list], extraCards, args: ['--json'] });
    assert.equal(result.status, 0, describeSpawn(result));
    const added = new Set(receipt.added_urls);
    assert.ok(added.has(at('europeco')), `${list}: the region alone does not drop it`);
    assert.ok(added.has(at('spainco')), `${list}`);
    assert.ok(!added.has(at('parisco')), `${list}: a stated place outside the filter still drops`);
    assert.ok(pipeline.includes(`${at('europeco')} | EuropeCo | Cloud Engineer | note: ${note}; first seen`), pipeline);
    assert.ok(pipeline.includes(`${at('spainco')} | SpainCo | Cloud Engineer | note: remote, open to Spain; first seen`), pipeline);
    if (list[0] === '  allow:') assert.match(result.stderr, / 1 matches where you can work; the Map has no location for 1 more\./);
  }
});

test('--verify: a kept Map offer found dead hands over to its live copy in another country', () => {
  const DEAD = 'https://boards.greenhouse.io/bigco/jobs/101';
  const LIVE = 'https://boards.greenhouse.io/bigco/jobs/102';
  const { result, receipt } = runScan({
    index: 'on',
    extraCards: [
      card('jc_000000000000000000000011', 'ML Engineer', 'BigCo', DEAD, ['Berlin|Berlin|BE|Deutschland|DEU']),
      card('jc_000000000000000000000012', 'ML Engineer', 'BigCo', LIVE, ['Bern|Bern|BE|Schweiz|CHE']),
    ],
    live: ['https://boards-api.greenhouse.io/v1/boards/bigco/jobs/102'],
    args: ['--dry-run', '--json', '--verify'],
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.ok(receipt.added_urls.some((u) => u === LIVE), `the live copy stands in: ${JSON.stringify(receipt.added_urls)}`);
  assert.ok(!receipt.added_urls.some((u) => u === DEAD), 'the dead one is not added');
});

test('index: a scan that saves after another one keeps its searches and does not undo its rotation', () => {
  // Another scan saved while this one waited for the state file: it moved the
  // rotation on (generation 3) and left a search of its own with a cursor.
  const theirs = {
    consent: 'no', rotation_start_at: 12, rotation_generation: 3,
    searches: { '[["query","Role25* Lead*"]]': { since: '2026-11-02T00:00:00Z', cursor: 'c-other', cursor_built_at: '2026-11-02T00:00:00Z' } },
  };
  const keywords = Array.from({ length: 30 }, (_, i) => `Role${i} Lead`);
  const { result, savedState } = runScan({
    index: 'on', args: ['--json'], keywords,
    extraEnv: { FAKE_AT_STATE_LOCK: JSON.stringify(theirs), FAKE_INDEX_429_AFTER: '1' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(savedState.consent, 'no', 'their write landed before this one');
  assert.equal(savedState.searches['[["query","Role25* Lead*"]]']?.cursor, 'c-other', 'their search keeps its cursor');
  assert.ok(savedState.searches['[["query","Role0* Lead*"]]'], 'this scan saved its own search too');
  assert.equal(savedState.rotation_start_at, 12, 'a position another scan moved is newer than this one\'s');
  assert.equal(savedState.rotation_generation, 3, 'and its generation stands too');
});

test('index: a dry run reports the rotation another scan saved during the search', () => {
  const keywords = Array.from({ length: 30 }, (_, i) => `Role${i} Lead`);
  const theirs = { rotation_start_at: 1, rotation_generation: 3, searches: {} };
  const { result, savedState } = runScan({
    index: 'on', keywords, args: ['--dry-run'],
    extraEnv: { FAKE_STATE_DURING_FETCH: JSON.stringify(theirs), FAKE_INDEX_429_AFTER: '1' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(savedState, theirs);
  assert.match(result.stdout, /The next window would cover 24 more keywords/);
  assert.match(result.stdout, /the next scan would start at "Role1 Lead"/);
});

test('index: with more title keywords than one scan sends, a state file that is not valid keeps the turn another scan saved', () => {
  const keywords = Array.from({ length: 30 }, (_, i) => `Role${i} Lead`);
  const state = ['not', 'the', 'state'];
  const extraEnv = { FAKE_INDEX_429_AFTER: '1' };
  // Not valid from start to end: nothing is saved over it, and the scan says where the next one starts.
  const stays = runScan({ state, index: 'on', args: [], keywords, extraEnv });
  assert.equal(stays.result.status, 0, describeSpawn(stays.result));
  assert.deepEqual(stays.savedState, state);
  assert.match(stays.result.stderr, /could not save the career-ops index state: .*is not a JSON object, so it was left as it is/);
  // Repaired while the scan ran: the turn in the repaired file stands, and so
  // does the place of a search this scan sent and read to its end.
  const place = { since: '2026-11-02T00:00:00Z', cursor: 'c-0', cursor_built_at: '2026-11-02T00:00:00Z' };
  const repaired = { consent: 'no', rotation_start_at: 12, rotation_generation: 3, searches: { '[["query","Role0* Lead*"]]': place } };
  const during = runScan({ state, index: 'on', args: [], keywords, extraEnv: { ...extraEnv, FAKE_AT_STATE_LOCK: JSON.stringify(repaired) } });
  assert.equal(during.result.status, 0, describeSpawn(during.result));
  assert.match(during.result.stderr, /searches keep their place: data\/\.career-ops-index\.json could not be read when this scan started\./);
  assert.equal(during.savedState.consent, 'no');
  assert.equal(during.savedState.rotation_start_at, 12);
  assert.equal(during.savedState.rotation_generation, 3);
  assert.deepEqual(during.savedState.searches['[["query","Role0* Lead*"]]'], place);
  assert.match(during.result.stdout, /and the next scan starts at "Role12 Lead"/);
});
