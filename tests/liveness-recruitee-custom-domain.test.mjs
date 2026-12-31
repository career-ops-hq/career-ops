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

// Trusted proxy egress sends provider requests past the stubbed fetch, here and
// in the child process, which inherits this environment.
delete process.env.CAREER_OPS_TRUST_PROXY_EGRESS;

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
    assert.equal(verdict.postingUrl, 'https://acmegmbh.recruitee.com/o/engineer-1');
    assert.ok(verdict.reason.endsWith(verdict.postingUrl));
    assert.deepEqual(calls, [`${API}engineer-1`]);
  }
});

test('closure text is read in the scanned language, and not from a related-jobs section', async () => {
  const filled = '<p>This position has been filled.</p>';
  const open = '<p>Build things.</p>';
  const related = await recheck(PAGE, () => json(offer({ description: `${open}<h2>Related jobs</h2>${filled}` })));
  assert.equal(related.verdict?.result, 'active');
  const errorLink = await recheck('https://acme.example/o/engineer-1?error=true', () => json(offer({ description: open })));
  assert.equal(errorLink.verdict?.result, 'active', 'the scanned URL is not closure text');

  const bilingual = (en) => json(offer({ description: open, translations: { de: { description: open }, en: { description: en } } }));
  assert.equal((await recheck(PAGE, () => bilingual(filled))).verdict, null, 'the English version is closed');
  assert.equal((await recheck(PAGE, () => bilingual(open))).verdict?.result, 'active');

  const titled = (en) => json(offer({ title: 'Engineer', description: open, translations: { de: { title: 'Ingenieur', description: open }, en: { title: en, description: open } } }));
  assert.equal((await recheck(PAGE, () => titled('This position has been filled'))).verdict, null, 'the English title is closed');
  assert.equal((await recheck(PAGE, () => titled('Engineer'))).verdict?.result, 'active');
});

test('the board address keeps a scanned language only when the offer has several', async () => {
  const board = 'https://acmegmbh.recruitee.com/o/engineer-1';
  const page = 'https://acme.example/o/engineer-1';
  for (const [query, translations, expected] of [
    ['?lang=en', { de: {}, en: {} }, `${board}?lang=en`],
    ['?lang=en', { en: {} }, board], // the board redirects this one to the bare page
    ['?lang=fr', { de: {}, en: {} }, board],
    ['', { de: {}, en: {} }, board],
    ['?lang=en', undefined, board],
  ]) {
    const { verdict } = await recheck(page + query, () => json(offer({ translations })));
    assert.equal(verdict?.postingUrl, expected, `${query} ${JSON.stringify(translations)}`);
  }
});

test('an offer that carries only `url` matches, as it does in the provider', async () => {
  const respond = () => json(offer({ careers_url: undefined, url: 'https://acme.example/o/engineer-1' }));
  assert.equal((await recheck(PAGE, respond)).verdict?.result, 'active');
});

test('the expired verdict stands when the board does not list the offer', async () => {
  for (const respond of [
    () => json({ error: 'Not Found' }, 404),
    () => json(offer({ status: 'closed' })),
    () => json({ offer: { status: 'closed' } }),
    () => json(offer({ title: 'This position has been filled', description: '<p>Build things.</p>' })),
    () => json(offer({ description: '<p>This position has been filled.</p>' })),
    // a title that reads as a related-jobs heading does not hide the description, nor the reverse
    () => json(offer({ title: 'Other jobs: Engineer', description: '<p>This position has been filled.</p>' })),
    () => json(offer({ title: 'This position has been filled', description: '<h2>Related jobs</h2><p>Build things.</p>' })),
    () => json(offer({ description: '<p>Build things.</p>', requirements: '<p>This position has been filled.</p>' })),
    () => json(offer({ careers_url: 'https://other.example/o/engineer-1' })),
    () => json(offer({ careers_url: 'https://acme.example/o/engineer-2' })),
  ]) {
    assert.equal((await recheck(PAGE, respond)).verdict, null);
  }
});

test('a board that cannot answer gives uncertain, not expired', async () => {
  for (const respond of [
    () => json({}, 429),
    () => json({}, 503),
    () => json({}),
    () => json({ offer: null }),
    () => json({ offer: [] }),
    () => json({ offer: {} }),
    () => json({ offer: { status: 'published' } }), // no address to match
    () => json(offer({ status: null })),
    () => json(offer({ careers_url: 'not a url' })),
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
  'https://acme.example/o/filled-1\t2026-12-25\trecruitee-api\tEngineer\tAcme GmbH\tadded\tBerlin',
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

const at = (host, slug = 'unscanned') => ({ host, slug });

test('the tenant comes from scan history and portals.yml, never from a guess', () => {
  const dir = dataRoot();
  try {
    const paths = { historyPath: join(dir, 'data', 'scan-history.tsv'), portalsPath: join(dir, 'portals.yml') };
    const apisFor = createRecruiteeApiLookup(paths);
    assert.deepEqual(apisFor(at('acme.example', 'engineer-1')), [API]);
    assert.deepEqual(apisFor(at('acme.example')), [API], 'one tenant on the host answers for an unscanned posting');
    assert.deepEqual(apisFor(at('globex.example', 'analyst-1')), [], 'the company is not on Recruitee in portals.yml');
    assert.deepEqual(apisFor(at('initech.example', 'clerk-1')), [], 'the row did not come from Recruitee');
    assert.deepEqual(apisFor(at('unknown.example')), []);

    writeFileSync(paths.portalsPath, 'tracked_companies: [');
    assert.deepEqual(createRecruiteeApiLookup(paths)(at('acme.example')), [], 'malformed portals.yml');
    assert.deepEqual(createRecruiteeApiLookup({ historyPath: join(dir, 'none'), portalsPath: join(dir, 'none') })(at('acme.example')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two tenants on one host each answer only for their own postings, and a disabled one for none', () => {
  const dir = dataRoot(`${PORTALS}  - name: Acme Labs
    careers_url: https://acmelabs.recruitee.com
  - name: Hooli
    enabled: false
    careers_url: https://hooli.recruitee.com
`);
  try {
    const paths = { historyPath: join(dir, 'data', 'scan-history.tsv'), portalsPath: join(dir, 'portals.yml') };
    writeFileSync(paths.historyPath, `${HISTORY}https://acme.example/o/chemist-1\t2026-12-25\trecruitee-api\tChemist\tAcme Labs\tadded\tBerlin
https://hooli.example/o/pm-1\t2026-12-25\trecruitee-api\tPM\tHooli\tadded\tBerlin
`);
    const apisFor = createRecruiteeApiLookup(paths);
    assert.deepEqual(apisFor(at('acme.example', 'engineer-1')), [API]);
    assert.deepEqual(apisFor(at('acme.example', 'chemist-1')), ['https://acmelabs.recruitee.com/api/offers/']);
    assert.deepEqual(apisFor(at('acme.example')), [], 'nothing says which tenant an unscanned posting belongs to');
    assert.deepEqual(apisFor(at('hooli.example', 'pm-1')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unreadable scan history gives uncertain with its own reason', async () => {
  const dir = dataRoot();
  try {
    const apisFor = createRecruiteeApiLookup({ historyPath: join(dir, 'data'), portalsPath: join(dir, 'portals.yml') });
    const verdict = await recheckRecruiteeOffer(PAGE, apisFor);
    assert.equal(verdict?.result, 'uncertain');
    assert.equal(verdict.code, 'recruitee_lookup_failed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The page check is replaced by a stub, so the run needs neither a browser nor
// the network. Every page is gone, except one that says the role is filled.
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
      + 'export const checkUrlLivenessWithFallback = async (page, url) => url.includes("/o/filled-1")'
      + ' ? { result: "expired", code: "expired_body", reason: "position filled" }'
      + ' : { result: "expired", code: "http_gone", reason: "HTTP 404" };') };
  }
  if (from.endsWith('/check-liveness.mjs') && specifier === './lib/hardened-chromium.mjs') {
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(
      'export const chromium = { launch: async () => ({ close: async () => {} }) };') };
  }
  return next(specifier, context);
}\`));
globalThis.fetch = async (url) => {
  const slug = String(url).startsWith(process.env.MOCK_API) ? String(url).slice(process.env.MOCK_API.length) : '';
  return slug === 'engineer-1' || slug === 'filled-1'
    ? new Response(JSON.stringify({ offer: { status: 'published', careers_url: 'https://acme.example/o/' + slug } }), { status: 200 })
    : new Response('{"error":"Not Found"}', { status: 404 });
};
`;

test('check-liveness keeps the live posting open and still retires the closed one, under the scanned URLs', async () => {
  const dir = dataRoot();
  try {
    const preload = join(dir, 'stub.mjs');
    writeFileSync(preload, STUB);
    const closed = 'https://acme.example/o/engineer-2?lang=en';
    const filled = 'https://acme.example/o/filled-1'; // still published, but its page says it is filled
    const log = join(dir, 'data', 'liveness-checks.tsv');
    const { code, stdout, stderr } = await new Promise((resolve) => {
      execFile(process.execPath, [
        '--import', pathToFileURL(preload).href, join(ROOT, 'check-liveness.mjs'), '--no-fallback', PAGE, closed, filled,
      ], {
        encoding: 'utf-8',
        timeout: 30_000,
        env: {
          ...process.env,
          CAREER_OPS_ROOT: dir,
          CAREER_OPS_DATA_DIR: '',
          CAREER_OPS_PORTALS: join(dir, 'portals.yml'),
          CAREER_OPS_SCAN_HISTORY: join(dir, 'data', 'scan-history.tsv'),
          CAREER_OPS_LIVENESS_LOG: log,
          MOCK_API: API,
        },
      }, (err, out, errOut) => resolve({ code: err ? err.code : 0, stdout: out, stderr: errOut }));
    });
    assert.equal(code, 1, stderr);
    assert.match(stdout, /Results: 1 active {2}2 expired {2}0 uncertain/, stderr);
    assert.match(stdout, /still publishes it: https:\/\/acmegmbh\.recruitee\.com\/o\/engineer-1/);
    const added = readFileSync(join(dir, 'data', 'scan-history.tsv'), 'utf-8').slice(HISTORY.length).trim().split('\n');
    assert.deepEqual(added.map((row) => row.split('\t')[0]), [closed, filled], 'only the closed postings are retired');
    assert.ok(added.every((row) => row.split('\t')[5] === 'skipped_expired'));

    const row = readFileSync(log, 'utf-8').split('\n').find((line) => line.startsWith(PAGE));
    assert.equal(row?.split('\t')[4], 'https://acmegmbh.recruitee.com/o/engineer-1', 'the log keeps the scanned URL and carries the live one');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
