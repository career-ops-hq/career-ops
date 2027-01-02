// scan.mjs with rate_limit_retry.browser: boards that answer every plain
// request with a Cloudflare 429 are read through the headless browser, last.
// The real scan runs; fetch and Chromium are stubbed in a preload.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CAREER_OPS_')));

/** @returns {Promise<{ status: number | null, stdout: string, stderr: string }>} */
const run = (file, args, options) => new Promise((done) => {
  const child = execFile(file, args, options, (_err, stdout, stderr) => done({ status: child.exitCode, stdout, stderr }));
});

async function scan({ browser, refusedInBrowser = [], failsOnce = {}, boards = ['alpha', 'beta'], retries = 1, provider = 'workday', extra = [], tenants = {}, env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-browser-refused-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'profile.yml'), '');
    writeFileSync(join(dir, 'portals.yml'), [
      'title_filter:', '  positive: [Engineer]',
      'rate_limit_retry:', '  rounds: 0', ...(browser === undefined ? [] : [`  browser: ${browser}`]),
      'browser_retry:', `  retries: ${retries}`, '  base_delay_s: 0',
      'tracked_companies:',
      ...boards.flatMap((n) => [`  - name: ${n}`, `    careers_url: https://${tenants[n] ?? n}.${provider === 'workday' ? `wd5.myworkdayjobs.com/${tenants[n] ? n : 'Jobs'}` : 'eightfold.ai/careers'}`, '    enabled: true', ...extra]), '',
    ].join('\n'));
    const at = (name) => pathToFileURL(join(dir, name)).href;
    writeFileSync(join(dir, 'chromium.mjs'), `
import { appendFileSync } from 'node:fs';
import { fakeCdpContext } from ${JSON.stringify(pathToFileURL(join(ROOT, 'tests', 'helpers', 'fake-cdp.mjs')).href)};
const log = (line) => appendFileSync(new URL('./browser.log', import.meta.url), line + '\\n');
const refused = ${JSON.stringify(refusedInBrowser)};
const failsOnce = ${JSON.stringify(failsOnce)};
let url = 'about:blank';
const page = {
  url: () => url,
  goto: async (target) => { url = target; },
  context: fakeCdpContext(async (_fn, req) => {
    const name = new URL(req.url).hostname.split('.')[0];
    log('request ' + name);
    // One answer, or a list of them, one per request.
    const failure = Array.isArray(failsOnce[name]) ? failsOnce[name].shift() : failsOnce[name];
    if (!Array.isArray(failsOnce[name])) delete failsOnce[name];
    if (failure) return failure;
    if (refused.includes(name)) return { status: 429, ok: false, retryAfter: null, cfMitigated: null, body: '' };
    return { status: 200, ok: true, retryAfter: null, cfMitigated: null, body: JSON.stringify({ total: 1, jobPostings: [
      { title: 'Platform Engineer', externalPath: '/job/Pune/Platform-Engineer_R-1', locationsText: 'Pune', postedOn: 'Posted Today', bulletFields: ['R-1'] }] }) };
  }),
};
export const chromium = { launch: async () => { log('launch'); return { newContext: async () => ({ newPage: async () => page }), close: async () => log('close') }; } };
`);
    writeFileSync(join(dir, 'hooks.mjs'), `
export async function resolve(specifier, context, next) {
  if (specifier.endsWith('/hardened-chromium.mjs')) return { url: ${JSON.stringify(at('chromium.mjs'))}, shortCircuit: true };
  return next(specifier, context);
}
`);
    writeFileSync(join(dir, 'preload.mjs'), `
import { register } from 'node:module';
register(${JSON.stringify(at('hooks.mjs'))});
globalThis.fetch = async () => new Response('challenge', { status: 429, headers: { 'cf-mitigated': 'challenge' } });
`);
    const r = await run(NODE, ['--import', at('preload.mjs'), join(ROOT, 'scan.mjs')], {
      cwd: dir, encoding: 'utf-8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
      env: { ...cleanEnv(), CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: join(dir, 'portals.yml'), CAREER_OPS_PROFILE: join(dir, 'profile.yml'), CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', ...env },
    });
    const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf-8') : '');
    return { status: r.status, out: r.stderr + r.stdout, browser: read('browser.log').split('\n').filter(Boolean), pipeline: read('data/pipeline.md') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Each scan mostly waits between its requests, so they run side by side.
describe('scan.mjs, boards refused over plain HTTP', { concurrency: 5 }, () => {
test('refusals from other tenants never cost a board one of its own tries', async () => {
  const boards = ['alpha', 'beta', 'gamma', 'delta', 'omega'];
  const r = await scan({ browser: true, boards, refusedInBrowser: boards });
  const asked = r.browser.filter((l) => l.startsWith('request ')).map((l) => l.slice(8));
  for (const name of boards) {
    assert.equal(asked.filter((n) => n === name).length, 2, `${name}: a first try and one retry: ${asked}\n${r.out}`);
  }
  assert.equal(new Set(asked.slice(0, 5)).size, 5, `every board is asked before any is asked again: ${asked}`);
});

test('retries: 0 still asks a board that comes after three refusals', async () => {
  const r = await scan({ browser: true, retries: 0, boards: ['alpha', 'beta', 'gamma', 'delta'], refusedInBrowser: ['alpha', 'beta', 'gamma'] });
  assert.equal(r.browser.filter((l) => l.startsWith('request ')).length, 4, r.browser.join('\n') + r.out);
  assert.match(r.pipeline, /delta\.wd5\.myworkdayjobs\.com/, r.out);
});

test('browser: true reads both refused boards with one browser', async () => {
  const r = await scan({ browser: true });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.browser.filter((l) => l === 'launch').length, 1, r.out);
  assert.equal(r.browser.at(-1), 'close');
  assert.match(r.pipeline, /alpha\.wd5\.myworkdayjobs\.com/);
  assert.match(r.pipeline, /beta\.wd5\.myworkdayjobs\.com/);
});

test('without the key no browser starts and the boards are reported as failed', async () => {
  const r = await scan({});
  assert.deepEqual(r.browser, []);
  assert.doesNotMatch(r.pipeline, /myworkdayjobs/);
  assert.match(r.out, /429/);
});

test('a board refused in the browser too gets its retry, and the other one is still read', async () => {
  const r = await scan({ browser: true, refusedInBrowser: ['alpha'] });
  assert.equal(r.browser.filter((l) => l === 'request alpha').length, 2, r.browser.join('\n') + r.out);
  assert.match(r.pipeline, /beta\.wd5\.myworkdayjobs\.com/);
  assert.doesNotMatch(r.pipeline, /alpha\.wd5/);
  assert.match(r.out, /alpha/);
});

test('a server error or a timeout in the browser gets the retry too; a 404 or a challenge does not', async () => {
  const http = (status) => ({ status, ok: false, retryAfter: null, cfMitigated: null, body: '' });
  const r = await scan({ browser: true, failsOnce: { alpha: http(503), beta: { failed: 'signal is aborted', timedOut: true } } });
  assert.match(r.pipeline, /alpha\.wd5/, r.browser.join('\n') + r.out);
  assert.match(r.pipeline, /beta\.wd5/, r.browser.join('\n') + r.out);
  const gone = await scan({ browser: true, failsOnce: { alpha: http(404) } });
  assert.equal(gone.browser.filter((l) => l === 'request alpha').length, 1, gone.browser.join('\n') + gone.out);
  assert.match(gone.pipeline, /beta\.wd5/);
  const walled = await scan({ browser: true, failsOnce: { alpha: { ...http(429), cfMitigated: 'challenge' } } });
  assert.equal(walled.browser.filter((l) => l === 'request alpha').length, 1, walled.browser.join('\n') + walled.out);
});

test('after a challenge nothing more is asked of that board: no probe, no other API, no next query', async () => {
  const captcha = { status: 403, ok: false, retryAfter: null, cfMitigated: null, body: '<title>Access to this page has been denied</title>' };
  for (const [provider, extra] of [['workday', []], ['eightfold', []], ['eightfold', ['    eightfold:', '      queries: [engineer, designer]']]]) {
    const r = await scan({ browser: true, provider, extra, boards: ['alpha'], failsOnce: { alpha: captcha } });
    assert.equal(r.browser.filter((l) => l === 'request alpha').length, 1, `${provider} ${extra}: ${r.browser.join('\n')}${r.out}`);
  }
});

test('a challenge after an earlier failure still ends the tries of that board', async () => {
  const answer = (status, body = '') => ({ status, ok: false, retryAfter: null, cfMitigated: null, body });
  const queries = ['    eightfold:', '      queries: [engineer, designer, analyst]'];
  const r = await scan({ browser: true, provider: 'eightfold', extra: queries, boards: ['alpha'], retries: 2,
    failsOnce: { alpha: [answer(503), answer(403, '<title>Access to this page has been denied</title>')] } });
  assert.equal(r.browser.filter((l) => l === 'request alpha').length, 2, r.browser.join('\n') + r.out);
  assert.match(r.out, /CAPTCHA/, 'the challenge is the reason reported');
});

test('a tenant whose retry budget is spent is not waited for again; the other boards keep their tries', async () => {
  const page = { status: 200, ok: true, retryAfter: null, cfMitigated: null, body: JSON.stringify({ total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: 'Platform Engineer', externalPath: `/job/Pune/Platform-Engineer_R-${i}`, locationsText: 'Pune', postedOn: 'Posted Today', bulletFields: [`R-${i}`] })) }) };
  const busy = { status: 429, ok: false, retryAfter: null, cfMitigated: null, body: '' };
  // One tenant, two boards: the first answers, then refuses, and its retry is over budget.
  const options = { browser: true, boards: ['first', 'second'], tenants: { first: 'acme', second: 'acme' }, retries: 3, env: { CAREER_OPS_WORKDAY_RETRY_BUDGET_MS: '1' } };
  const alone = await scan({ ...options, failsOnce: { acme: [page, busy, busy, busy, busy] } });
  assert.match(alone.out, /tenant skipped for this run/, alone.out);
  assert.doesNotMatch(alone.out, /try 2 of 4/, 'no wait for a board that will not be asked');
  const beside = await scan({ ...options, boards: ['first', 'second', 'beta'], failsOnce: { acme: [page, busy, busy, busy, busy], beta: busy } });
  assert.match(beside.out, /try 2 of 4[^\n]*: beta\n/, beside.out);
  assert.match(beside.pipeline, /beta\.wd5/, beside.out);
});

test('a board queued before its tenant spent the budget is not waited for either', async () => {
  const page = { status: 200, ok: true, retryAfter: null, cfMitigated: null, body: JSON.stringify({ total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: 'Platform Engineer', externalPath: `/job/Pune/Platform-Engineer_R-${i}`, locationsText: 'Pune', postedOn: 'Posted Today', bulletFields: [`R-${i}`] })) }) };
  const busy = { status: 429, ok: false, retryAfter: null, cfMitigated: null, body: '' };
  // `first` is refused and queued; then `second`, of the same tenant, spends the budget.
  const options = { browser: true, tenants: { first: 'acme', second: 'acme' }, retries: 3, env: { CAREER_OPS_WORKDAY_RETRY_BUDGET_MS: '1' } };
  const alone = await scan({ ...options, boards: ['first', 'second'], failsOnce: { acme: [busy, page, busy, busy, busy] } });
  assert.match(alone.out, /skipped for the rest of this run/, alone.out);
  assert.doesNotMatch(alone.out, /try 2 of 4/, alone.out);
  assert.match(alone.out, /❌[^]*first/, 'it is still reported as not read');
  const beside = await scan({ ...options, boards: ['first', 'second', 'beta'], failsOnce: { acme: [busy, page, busy, busy, busy], beta: busy } });
  assert.match(beside.out, /try 2 of 4[^\n]*: beta\n/, beside.out);
  assert.match(beside.pipeline, /beta\.wd5/, beside.out);
});
});
