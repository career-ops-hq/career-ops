// tests/liveness-recruitee-custom-domain.test.mjs: a Recruitee tenant's own
// domain can 404 a posting its *.recruitee.com board still publishes (EWOR,
// 2026-12-25). check-liveness.mjs asks the board before it retires the posting.
//
// Run: node --test tests/liveness-recruitee-custom-domain.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRecruiteeApiLookup, recheckRecruiteeOffer } from '../providers/_recruitee-custom-domain.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const API = 'https://acmegmbh.recruitee.com/api/offers/';
const PAGE = 'https://acme.example/o/engineer-1?lang=en';
const offer = (over = {}) => ({ offer: { status: 'published', careers_url: 'https://acme.example/o/engineer-1', ...over } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

async function recheck(url, respond, apis = [API]) {
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (u) => { calls.push(String(u)); return respond(String(u)); };
  try {
    return { verdict: await recheckRecruiteeOffer(url, () => apis), calls };
  } finally {
    globalThis.fetch = previous;
  }
}

test('an offer the board still publishes under this address is active', async () => {
  for (const url of [PAGE, 'https://www.acme.example/o/engineer-1', 'https://acme.example/en/o/engineer-1/c/new']) {
    const { verdict, calls } = await recheck(url, () => json(offer()));
    assert.equal(verdict?.result, 'active', url);
    assert.equal(verdict.code, 'recruitee_board_open');
    assert.match(verdict.reason, /https:\/\/acmegmbh\.recruitee\.com\/o\/engineer-1/);
    assert.deepEqual(calls, [`${API}engineer-1`]);
  }
});

test('the expired verdict stands when the board does not list the offer', async () => {
  for (const respond of [
    () => json({ error: 'Not Found' }, 404),
    () => json(offer({ status: 'closed' })),
    () => json(offer({ careers_url: 'https://other.example/o/engineer-1' })),
    () => json(offer({ careers_url: 'https://acme.example/o/engineer-2' })),
    () => json({}),
  ]) {
    assert.equal((await recheck(PAGE, respond)).verdict, null);
  }
});

test('a board that cannot answer gives uncertain, not expired', async () => {
  for (const respond of [
    () => json({}, 429),
    () => json({}, 503),
    () => new Response('<html>', { status: 200 }),
    () => { throw new TypeError('fetch failed'); },
  ]) {
    const { verdict } = await recheck(PAGE, respond);
    assert.equal(verdict?.result, 'uncertain');
    assert.equal(verdict.code, 'recruitee_board_unavailable');
  }
});

test('no request for an unknown tenant, a recruitee.com page or another URL shape', async () => {
  assert.deepEqual(await recheck(PAGE, () => json(offer()), []), { verdict: null, calls: [] });
  for (const url of ['https://acmegmbh.recruitee.com/o/engineer-1', 'https://acme.example/jobs/1', 'https://acme.example/o/a%2Fb', 'http://acme.example/o/engineer-1', 'nope']) {
    assert.deepEqual(await recheck(url, () => json(offer())), { verdict: null, calls: [] }, url);
  }
});

const HISTORY = [
  'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
  `${PAGE}\t2026-12-25\trecruitee-api\tEngineer\tAcme GmbH\tadded\tBerlin`,
  'https://acme.example/o/engineer-2?lang=en\t2026-12-25\trecruitee-api\tEngineer\tAcme GmbH\tadded\tBerlin',
  'https://globex.example/o/analyst-1\t2026-12-25\trecruitee-api\tAnalyst\tGlobex\tadded\tBerlin',
  'https://initech.example/o/clerk-1\t2026-12-25\tgreenhouse-api\tClerk\tInitech\tadded\tBerlin',
  '',
].join('\n');
const PORTALS = `tracked_companies:
  - name: Acme GmbH
    careers_url: https://acmegmbh.recruitee.com
  - name: Initech
    careers_url: https://initech.recruitee.com
  - name: Globex
    careers_url: https://jobs.lever.co/globex
`;

function dataRoot(portals = PORTALS) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-recruitee-domain-'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'scan-history.tsv'), HISTORY);
  writeFileSync(join(dir, 'portals.yml'), portals);
  return dir;
}

test('the tenant comes from scan history and portals.yml, never from a guess', () => {
  const dir = dataRoot();
  try {
    const paths = { historyPath: join(dir, 'data', 'scan-history.tsv'), portalsPath: join(dir, 'portals.yml') };
    const apisFor = createRecruiteeApiLookup(paths);
    assert.deepEqual(apisFor('acme.example'), [API]);
    assert.deepEqual(apisFor('globex.example'), [], 'the company is not on Recruitee in portals.yml');
    assert.deepEqual(apisFor('initech.example'), [], 'the row did not come from Recruitee');
    assert.deepEqual(apisFor('unknown.example'), []);

    writeFileSync(paths.portalsPath, 'tracked_companies: [');
    assert.deepEqual(createRecruiteeApiLookup(paths)('acme.example'), [], 'malformed portals.yml');
    assert.deepEqual(createRecruiteeApiLookup({ historyPath: join(dir, 'none'), portalsPath: join(dir, 'none') })('acme.example'), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The page check is replaced by a stub that calls every page gone, so the run
// needs neither a browser nor the network.
const STUB = `
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(\`
export async function resolve(specifier, context, next) {
  const from = String(context.parentURL);
  if (from.endsWith('/check-liveness.mjs') && specifier === './liveness-browser.mjs') {
    const real = (await next(specifier, context)).url;
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(
      'export * from ' + JSON.stringify(real) + ';'
      + 'export const newLivenessPage = async () => ({});'
      + 'export const checkUrlLivenessWithFallback = async () => ({ result: "expired", code: "http_gone", reason: "HTTP 404" });') };
  }
  if (from.endsWith('/check-liveness.mjs') && specifier === './lib/hardened-chromium.mjs') {
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(
      'export const chromium = { launch: async () => ({ close: async () => {} }) };') };
  }
  return next(specifier, context);
}\`));
globalThis.fetch = async (url) => String(url) === process.env.MOCK_OPEN_API
  ? new Response(process.env.MOCK_OFFER, { status: 200 })
  : new Response('{"error":"Not Found"}', { status: 404 });
`;

test('check-liveness keeps the live posting open and still retires the closed one, under the scanned URLs', async () => {
  const dir = dataRoot();
  try {
    const preload = join(dir, 'stub.mjs');
    writeFileSync(preload, STUB);
    const closed = 'https://acme.example/o/engineer-2?lang=en';
    const { code, stdout, stderr } = await new Promise((resolve) => {
      execFile(process.execPath, [
        '--import', pathToFileURL(preload).href, join(ROOT, 'check-liveness.mjs'), '--no-fallback', PAGE, closed,
      ], {
        encoding: 'utf-8',
        timeout: 30_000,
        env: {
          ...process.env,
          CAREER_OPS_ROOT: dir,
          CAREER_OPS_DATA_DIR: '',
          CAREER_OPS_PORTALS: join(dir, 'portals.yml'),
          CAREER_OPS_LIVENESS_LOG: join(dir, 'data', 'liveness-checks.tsv'),
          MOCK_OPEN_API: `${API}engineer-1`,
          MOCK_OFFER: JSON.stringify(offer()),
        },
      }, (err, out, errOut) => resolve({ code: err ? err.code : 0, stdout: out, stderr: errOut }));
    });
    assert.equal(code, 1, stderr);
    assert.match(stdout, /Results: 1 active {2}1 expired {2}0 uncertain/, stderr);
    assert.match(stdout, /still publishes it: https:\/\/acmegmbh\.recruitee\.com\/o\/engineer-1/);
    const added = readFileSync(join(dir, 'data', 'scan-history.tsv'), 'utf-8').slice(HISTORY.length).trim().split('\n');
    assert.equal(added.length, 1, 'only the closed posting is retired');
    assert.equal(added[0].split('\t')[0], closed);
    assert.equal(added[0].split('\t')[5], 'skipped_expired');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
