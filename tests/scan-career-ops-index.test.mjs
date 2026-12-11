// scan.mjs with the career-ops index: the real scan against a scratch data
// root, with globalThis.fetch replaced by an --import preload that serves one
// fake Greenhouse board and a fake index, and logs every request. No network.
//
// Covers: the default (ask) without a terminal sends and stores nothing;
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
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BUILT = '2026-12-01T00:51:18Z';
const PORTAL_URL = 'https://jobs.example.com/acme/portal-1';
const HISTORY_URL = 'https://jobs.example.com/exampleco/history-1';
const PIPELINE_URL = 'https://jobs.example.com/bigco/pipeline-1';
const NEW_URL = 'https://jobs.example.com/bigco/new-1';

const GREENHOUSE = { jobs: [{ id: 1, title: 'Platform Engineer', absolute_url: PORTAL_URL, location: { name: 'Remote' }, first_published: '2026-11-30T00:00:00Z' }] };

const card = (id, title, employer, url) => ({ id, title, employer: { name: employer }, locations: ['Remote'], url, first_seen_at: '2026-11-30T10:00:00Z' });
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
  "import { appendFileSync } from 'node:fs';",
  'const log = process.env.FAKE_LOG;',
  'globalThis.fetch = async (input, init = {}) => {',
  '  const url = String(input?.url ?? input);',
  "  appendFileSync(log, `${(init.method || 'GET').toUpperCase()} ${url} ${init.body ?? ''}\\n`);",
  "  const json = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });",
  "  if (url.startsWith('https://mcp.career-ops.org/')) {",
  "    if (process.env.FAKE_INDEX_DOWN) return new Response('down', { status: 503 });",
  '    return json(process.env.FAKE_INDEX);',
  '  }',
  "  if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/acme/jobs')) return json(process.env.FAKE_GH);",
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

function runScan({ index, state = null, args = ['--dry-run', '--json'], down = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'co-scan-index-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'config', 'profile.yml'), '{}\n');
  writeFileSync(join(dir, 'data', 'scan-history.tsv'),
    `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${HISTORY_URL}\t2026-11-20\tgreenhouse-api\tData Engineer\tExampleCo\tadded\n`);
  writeFileSync(join(dir, 'data', 'pipeline.md'), `# Pipeline — Pending URLs\n\n## Pending\n\n- [ ] ${PIPELINE_URL} | BigCo | Backend Engineer\n\n## Processed\n`);
  if (state) writeFileSync(join(dir, 'data', '.career-ops-index.json'), JSON.stringify(state));
  const portals = [
    ...(index === undefined ? [] : [`index: ${index}`]),
    'title_filter:',
    '  positive:',
    '    - "Engineer"',
    'tracked_companies:',
    '  - name: Acme',
    '    careers_url: https://boards.greenhouse.io/acme',
    'job_boards: []',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'portals.yml'), portals);
  const preload = join(dir, 'fake-fetch.mjs');
  writeFileSync(preload, PRELOAD);
  const log = join(dir, 'requests.log');
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete env[name];
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), '--quiet', ...args], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 60_000,
    env: {
      ...env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_PORTALS: join(dir, 'portals.yml'),
      CAREER_OPS_HTTP_CACHE: '0',
      FAKE_LOG: log,
      FAKE_GH: JSON.stringify(GREENHOUSE),
      FAKE_INDEX: JSON.stringify(INDEX),
      ...(down ? { FAKE_INDEX_DOWN: '1' } : {}),
    },
  });
  const requests = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean) : [];
  const statePath = join(dir, 'data', '.career-ops-index.json');
  const savedState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf-8')) : null;
  rmSync(dir, { recursive: true, force: true });
  const indexRequests = requests.filter((r) => r.includes('mcp.career-ops.org'));
  let receipt = null;
  try { receipt = JSON.parse(result.stdout); } catch { /* not --json */ }
  return { result, requests, indexRequests, savedState, receipt };
}

test('index absent: the default (ask) without a terminal sends and stores nothing', () => {
  const { result, indexRequests, receipt, savedState } = runScan({});
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(indexRequests, []);
  assert.equal(receipt.index, undefined);
  assert.equal(savedState, null);
});

test('index: ask without a terminal neither asks, sends nor stores', () => {
  const { result, indexRequests, savedState } = runScan({ index: 'ask' });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.doesNotMatch(result.stderr, /Search the shared map too/);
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
  assert.deepEqual(receipt.index, { state: 'read', found: 4 });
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
  assert.deepEqual(real.savedState, { last_catalog_built_at: BUILT });
  const next = runScan({ index: 'on', state: real.savedState });
  const body = JSON.parse(next.indexRequests[0].split(' ').slice(2).join(' '));
  assert.equal(body.params.arguments.first_seen_since, BUILT);
});

test('index: on with the server down: the scan runs on the portals, one line, exit 0', () => {
  const { result, receipt, indexRequests, savedState } = runScan({ index: 'on', down: true, args: ['--dry-run'] });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(indexRequests.length, 1, 'a 5xx with no Retry-After is not retried');
  const lines = result.stdout.split('\n').filter((l) => l.includes('career-ops index: not reachable'));
  assert.deepEqual(lines, ['⚠️  career-ops index: not reachable (HTTP 503); this scan used your portals only.']);
  assert.match(result.stdout, /New offers added:\s+1/);
  assert.doesNotMatch(result.stdout, /Errors \(/);
  assert.equal(receipt, null);
  assert.equal(savedState, null);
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
