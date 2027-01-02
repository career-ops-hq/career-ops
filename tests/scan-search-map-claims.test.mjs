// tests/scan-search-map-claims.test.mjs — a --search-queries hit claims a
// posting only after the career-ops Map, and a hit --verify or experience_filter
// sets aside leaves a held Map row in place. No network and no browser.
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import * as nodeModule from 'node:module';

console.log('\nscan.mjs — search hits never displace career-ops Map postings');

const URL_HIT = 'https://jobs.lever.co/acmeco/platform-director-fixture';
const HELD = 'data/career-ops-map-held.jsonl';
// A search hit nothing else reports, so its row shows the search ran.
const URL_OTHER = 'https://careers.other.example/jobs/platform-fixture';
// The same company and role at a second URL.
const URL_TWIN = 'https://jobs.lever.co/acmeco/platform-director-twin';

// The index answers from here. By default it lists URL_HIT and liveness finds
// no Apply control on any page.
const preloadFor = ({ indexUrl = URL_HIT, verdict = { result: 'uncertain', code: 'no_apply_control', reason: 'no Apply control' } } = {}) => `
import { registerHooks } from 'node:module';
const url = ${JSON.stringify(indexUrl)};
const body = { jsonrpc: '2.0', id: 1, result: { content: [], isError: false, structuredContent: {
  notice: 'fixture', total: 1, catalog: { built_at: '2026-12-01T00:00:00Z' },
  results: [{ id: 'jc_000000000000000000000001', title: 'Director, Platform Engineering', employer: { name: 'Acme Co' },
    locations: ['Remote'], url, first_seen_at: '2026-11-30T10:00:00Z' }] } } };
globalThis.fetch = async (input) => String(input?.url ?? input).startsWith('https://mcp.career-ops.org/')
  ? new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  : new Response('not found', { status: 404 });
const data = (src) => 'data:text/javascript,' + encodeURIComponent(src);
const stubs = {
  // The JD read states a bar no small band reaches. Only used with experience_filter on.
  '/jd-years.mjs': (real) => data(
    'export * from ' + JSON.stringify(real + '?real') + ';' +
    'import { applyExperienceFilter as apply } from ' + JSON.stringify(real + '?real') + ';' +
    'export const applyExperienceFilter = (offers, filter, deps) =>' +
    ' apply(offers, filter, { ...deps, fetchJd: async () => "Requires 15+ years of experience." });'),
  '/lib/hardened-chromium.mjs': () => data('export const chromium = { launch: async () => ({ close: async () => {} }) };'),
  '/liveness-api.mjs': (real) => data(
    'export * from ' + JSON.stringify(real + '?real') + '; export const checkLivenessViaApi = async () => null;'),
  '/liveness-browser.mjs': (real) => data(
    'export * from ' + JSON.stringify(real + '?real') + ';' +
    'const verdict = async () => (${JSON.stringify(verdict)});' +
    'export const checkUrlLiveness = verdict; export const checkUrlLivenessWithFallback = verdict;' +
    'export const newLivenessPage = async () => ({}); export const installLivenessRouteGuard = async () => {};'),
};
registerHooks({ resolve(specifier, context, next) {
  const resolved = next(specifier, context);
  if (context.parentURL?.startsWith('data:')) return resolved;
  const hit = Object.keys(stubs).find((s) => resolved.url.endsWith(s));
  return hit ? { url: stubs[hit](resolved.url), shortCircuit: true } : resolved;
} });
`;

function scan({ portalsExtra, args, files = {}, queries = '', ...preloadOptions }) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-search-map-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  writeFileSync(join(dir, 'portals.yml'), `${portalsExtra}
title_filter:
  positive:
    - "Platform"
search_queries:
  - name: Lever Platform
    query: 'site:jobs.lever.co "Platform"'
    enabled: true
${queries}`);
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, preloadFor(preloadOptions));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase().startsWith('CAREER_OPS_')) delete env[k];
  const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf-8') : '');
  try {
    execFileSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), '--search-queries', ...args], {
      cwd: dir,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: join(dir, 'portals.yml'), CAREER_OPS_HTTP_CACHE: '0',
        CAREER_OPS_CLAUDE_BIN: join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs') },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
    });
    return { history: read('data/scan-history.tsv'), held: read(HELD) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.platform === 'win32') {
  pass('skipped: the fake claude is a shebang script');
} else if (typeof nodeModule.registerHooks !== 'function') {
  pass('skipped: module.registerHooks needs Node 22.15 or 23.5 and later');
} else {
  try {
    const { history } = scan({ portalsExtra: 'index: on\njob_boards: []', args: [] });
    const portal = history.split('\n').find((l) => l.startsWith(URL_HIT))?.split('\t')[2] ?? '';
    if (portal && !/^websearch/.test(portal)) pass(`the shared URL is recorded from the Map (${portal})`);
    else fail(`the search hit claimed the Map posting: ${JSON.stringify(portal)}`);
    const searched = (text) => text.split('\n').some((l) => l.startsWith(`${URL_OTHER}\t`) && l.split('\t')[5] === 'added');
    if (searched(history)) pass('the search ran beside the Map');
    else fail(`no search hit was added: ${history}`);

    const row = JSON.stringify({ company: 'Acme Co', title: 'Director, Platform Engineering', url: URL_HIT, location: 'Remote', held_on: '2026-12-01' });
    const { held, history: after } = scan({ portalsExtra: 'index: off', args: ['--verify'], files: { [HELD]: `${row}\n` } });
    const rejected = after.split('\n').map((l) => l.split('\t'))
      .some((c) => c[0] === URL_HIT && c[2] === 'websearch-api' && c[5] === 'skipped_no_apply_control');
    if (!rejected) fail(`--verify did not set the hit aside: ${after}`);
    else if (held.split('\n').filter(Boolean).some((l) => JSON.parse(l).url === URL_HIT)) pass('a set-aside search hit leaves the held Map row');
    else fail('the held Map row was deleted for a search hit --verify set aside');

    const dropped = scan({ portalsExtra: 'index: off\nexperience_filter:\n  years: 2\n  action: drop', args: [], files: { [HELD]: `${row}\n` } });
    const tooSenior = dropped.history.split('\n').map((l) => l.split('\t'))
      .some((c) => c[0] === URL_HIT && c[2] === 'websearch-api' && c[5] === 'skipped_experience');
    if (!tooSenior) fail(`experience_filter did not drop the hit: ${dropped.history}`);
    else if (dropped.held.split('\n').filter(Boolean).some((l) => JSON.parse(l).url === URL_HIT)) pass('a search hit experience_filter drops leaves the held Map row');
    else fail('the held Map row was deleted for a search hit experience_filter dropped');

    const twin = scan({ portalsExtra: 'index: on\njob_boards: []', args: ['--verify'], indexUrl: URL_TWIN,
      verdict: { result: 'active', code: 'ok' }, files: { [HELD]: `${row}\n` } });
    const added = (url) => twin.history.split('\n').some((l) => l.startsWith(`${url}\t`) && l.split('\t')[5] === 'added');
    if (!added(URL_TWIN) || added(URL_HIT)) fail(`expected only the Map twin to be added: ${twin.history}`);
    else if (twin.held.split('\n').filter(Boolean).some((l) => JSON.parse(l).url === URL_HIT)) pass('a search hit dropped as a same-role duplicate leaves the held Map row');
    else fail('the held Map row was deleted for a search hit dropped as a same-role duplicate');
    if (searched(twin.history)) pass('the search ran beside the Map twin');
    else fail(`no search hit was added beside the Map twin: ${twin.history}`);

    // Another wording of a hit the title filter rejects must not pin a URL whose
    // passing wording --verify set aside: the next scan has to check it again.
    const reworded = scan({ portalsExtra: 'index: off', args: ['--verify'],
      queries: '  - name: Lever Retitled\n    query: \'site:jobs.lever.co "Platform" retitled\'\n    enabled: true\n' });
    const statuses = reworded.history.split('\n').filter((l) => l.startsWith(`${URL_HIT}\t`)).map((l) => l.split('\t')[5]);
    if (statuses.includes('skipped_no_apply_control') && !statuses.includes('skipped_title')) pass('a wording --verify set aside leaves no title skip for the URL');
    else fail(`expected only skipped_no_apply_control for the URL: ${JSON.stringify(statuses)}`);

    // Inverse: a hit that is saved takes the held row off.
    const saved = scan({ portalsExtra: 'index: off', args: ['--verify'], verdict: { result: 'active', code: 'ok' }, files: { [HELD]: `${row}\n` } });
    const hitAdded = saved.history.split('\n').some((l) => l.startsWith(`${URL_HIT}\t`) && l.split('\t')[5] === 'added');
    if (!hitAdded) fail(`the search hit was not saved: ${saved.history}`);
    else if (saved.held.split('\n').filter(Boolean).some((l) => JSON.parse(l).url === URL_HIT)) fail('a saved search hit left its held Map row behind');
    else pass('a saved search hit takes the held Map row off');
  } catch (err) {
    fail(`e2e scan run failed: ${err.message}\n${err.stderr ?? ''}`);
  }
}
