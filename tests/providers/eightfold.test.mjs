// tests/providers/eightfold.test.mjs — contract test for the Eightfold AI
// provider. Auto-discovered by test-all.mjs under tests/**; no registration.
// Run alone with: node test-all.mjs --only providers/eightfold
//
// Every fixture here is synthetic (acme/other/big.eightfold.ai). Nothing in
// this file touches the network.

import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — eightfold');

// Validate derived URLs by PARSED hostname, never by substring-matching the
// URL string — a trusted host fragment can appear in a hostile URL's
// path/query/userinfo (CodeQL js/incomplete-url-substring-sanitization).
// Mirrors the discipline in tests/providers/oraclecloud.test.mjs.
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return null; } };

// A ctx that records every URL + options it is asked for and replays canned
// pages keyed by the `start` offset.
function mockCtx(pages) {
  const calls = [];
  return {
    calls,
    ctx: {
      transport: 'http',
      fetchText: async () => '',
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        calls.push({ url, opts });
        const start = Number(new URL(url).searchParams.get('start') || '0');
        return pages[start] ?? { positions: [], count: 0 };
      },
    },
  };
}

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/eightfold.mjs')).href);
  const ef = mod.default;
  const { resolveTenant, buildApiUrl, buildJobUrl, parseEightfoldResponse } = mod;

  // ── id ──────────────────────────────────────────────────────────────
  if (ef.id === 'eightfold') pass('eightfold.id is "eightfold"');
  else fail(`eightfold.id is ${JSON.stringify(ef.id)}`);

  // ── detect ──────────────────────────────────────────────────────────
  const hit = ef.detect({ name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers' });
  if (hit && hostOf(hit.url) === 'acme.eightfold.ai'
      && new URL(hit.url).pathname === '/api/apply/v2/jobs'
      && new URL(hit.url).searchParams.get('start') === '0') {
    pass('eightfold.detect() derives the /api/apply/v2/jobs URL from a tenant careers_url');
  } else {
    fail(`eightfold.detect(careers) returned ${JSON.stringify(hit)}`);
  }

  // `domain` is optional — the server infers it from the tenant host — but is
  // forwarded when the entry supplies one, since multi-brand tenants scope by it.
  if (!new URL(hit.url).searchParams.has('domain')) {
    pass('eightfold.detect() omits domain= when the entry does not supply one');
  } else {
    fail(`eightfold.detect() should omit domain=, got ${hit.url}`);
  }

  const withDomain = ef.detect({ name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers?domain=acme.example' });
  if (new URL(withDomain.url).searchParams.get('domain') === 'acme.example') {
    pass('eightfold.detect() carries domain= through from the careers_url query');
  } else {
    fail(`domain passthrough returned ${JSON.stringify(withDomain?.url)}`);
  }

  const overridden = ef.detect({
    name: 'Acme',
    careers_url: 'https://acme.eightfold.ai/careers?domain=from-url.example',
    domain: 'explicit.example',
  });
  if (new URL(overridden.url).searchParams.get('domain') === 'explicit.example') {
    pass('eightfold.detect() lets an explicit entry.domain override the URL query');
  } else {
    fail(`domain override returned ${JSON.stringify(overridden?.url)}`);
  }

  // api: takes precedence over careers_url (greenhouse/ashby/oraclecloud house rule).
  const apiFirst = ef.detect({
    name: 'Branded',
    api: 'https://pinned.eightfold.ai/api/apply/v2/jobs',
    careers_url: 'https://other.eightfold.ai/careers',
  });
  if (hostOf(apiFirst?.url) === 'pinned.eightfold.ai') {
    pass('eightfold.detect() honors api: over careers_url');
  } else {
    fail(`api precedence returned ${JSON.stringify(apiFirst)}`);
  }

  // ── detect: SSRF pin (do not delete) ────────────────────────────────
  // The host regex is what stands between a portals.yml entry and an arbitrary
  // outbound fetch. Every one of these must produce a null detect().
  const badEntries = [
    // branded CNAME — a real tenant's board, but not *.eightfold.ai
    { name: 'B', careers_url: 'https://careers.acme.example/careers' },
    { name: 'B', careers_url: 'https://evil.example/careers' },
    // the apex itself and multi-label subdomains are not tenant hosts
    { name: 'B', careers_url: 'https://eightfold.ai/careers' },
    { name: 'B', careers_url: 'https://a.b.eightfold.ai/careers' },
    // lookalike suffix
    { name: 'B', careers_url: 'https://acme.eightfold.ai.evil.example/careers' },
    // trusted host relegated to the path / hidden in userinfo
    { name: 'B', careers_url: 'https://evil.example/acme.eightfold.ai/careers' },
    { name: 'B', careers_url: 'https://acme.eightfold.ai@evil.example/careers' },
    // plaintext
    { name: 'B', careers_url: 'http://acme.eightfold.ai/careers' },
    // nothing to go on
    {}, { name: 'B' }, { name: 'B', careers_url: null }, { name: 'B', careers_url: 42 },
    { name: 'B', careers_url: 'not a url' },
  ];
  const detectLeaks = badEntries.filter((e) => ef.detect(e) !== null);
  if (detectLeaks.length === 0) {
    pass(`eightfold.detect() returns null for all ${badEntries.length} untrusted / unusable entries (SSRF pin)`);
  } else {
    fail(`eightfold.detect() accepted: ${detectLeaks.map((e) => e.careers_url).join(' | ')}`);
  }

  // ── resolveTenant / buildApiUrl / buildJobUrl ───────────────────────
  const tenant = resolveTenant({ name: 'Acme', careers_url: 'https://ACME.eightfold.ai/careers' });
  if (tenant?.host === 'acme.eightfold.ai' && tenant.domain === null) {
    pass('resolveTenant() lowercases the host and reports a null domain when absent');
  } else {
    fail(`resolveTenant returned ${JSON.stringify(tenant)}`);
  }

  const paged = buildApiUrl({ host: 'acme.eightfold.ai', domain: 'acme.example' }, 30, 10);
  const pp = new URL(paged).searchParams;
  if (pp.get('start') === '30' && pp.get('num') === '10' && pp.get('domain') === 'acme.example') {
    pass('buildApiUrl() sets domain/start/num');
  } else {
    fail(`buildApiUrl returned ${paged}`);
  }

  const fallbackUrl = buildJobUrl({ host: 'acme.eightfold.ai', domain: 'acme.example' }, '99');
  if (hostOf(fallbackUrl) === 'acme.eightfold.ai' && new URL(fallbackUrl).searchParams.get('pid') === '99') {
    pass('buildJobUrl() builds the tenant fallback posting URL from a pid');
  } else {
    fail(`buildJobUrl returned ${fallbackUrl}`);
  }

  // ── parseEightfoldResponse (pure) ───────────────────────────────────
  const T = { host: 'acme.eightfold.ai', domain: 'acme.example' };
  const fixture = {
    count: 6,
    positions: [
      // 0: full row, canonical URL on a branded host (accepted — display-only)
      {
        id: 1001,
        name: 'Staff Backend Engineer',
        location: 'Berlin,Germany',
        locations: ['Berlin,Germany', 'Munich,Germany'],
        t_create: 1_780_000_000,
        t_update: 1_781_000_000,
        canonicalPositionUrl: 'https://careers.acme.example/careers/job/1001',
      },
      // 1: no canonicalPositionUrl → tenant fallback built from id
      { id: 1002, name: 'Data Platform Lead', location: 'Berlin,Germany', t_create: 1_780_500_000 },
      // 2: title only under posting_name
      { id: 1003, posting_name: 'Product Manager', location: 'Munich,Germany' },
      // 3: DROP — no title at all
      { id: 1004, location: 'Berlin,Germany', canonicalPositionUrl: 'https://careers.acme.example/careers/job/1004' },
      // 4: DROP — no id and no usable URL
      { name: 'Ghost Role', location: 'Berlin,Germany' },
      // 5: DROP — non-https canonical URL and no id to fall back on
      { name: 'Insecure Role', location: 'Berlin', canonicalPositionUrl: 'http://careers.acme.example/careers/job/1005' },
      // 6: not an object
      null,
    ],
  };
  const parsed = parseEightfoldResponse(fixture, T, 'Acme');

  if (parsed.length === 3) {
    pass('parseEightfoldResponse() drops rows with no title / no id / no https URL (7 in → 3 out)');
  } else {
    fail(`drop rules: expected 3 kept, got ${parsed.length}: ${JSON.stringify(parsed.map((j) => j.title))}`);
  }

  const first = parsed[0];
  if (first?.title === 'Staff Backend Engineer'
      && first.url === 'https://careers.acme.example/careers/job/1001'
      && first.company === 'Acme'
      && first.location === 'Berlin,Germany · Munich,Germany') {
    pass('parseEightfoldResponse() maps title/url/company and folds locations[] into location');
  } else {
    fail(`row mapping: ${JSON.stringify(first)}`);
  }

  // t_create is epoch SECONDS — not ms, and not an ISO string like every
  // other provider's date field. Getting this wrong dates postings to 1970.
  if (first?.postedAt === 1_780_000_000_000) {
    pass('parseEightfoldResponse() converts t_create (epoch seconds) to epoch ms');
  } else {
    fail(`postedAt = ${first?.postedAt} (expected 1780000000000)`);
  }

  if (parsed[1]?.url === buildJobUrl(T, '1002')) {
    pass('parseEightfoldResponse() falls back to the tenant posting URL when canonicalPositionUrl is absent');
  } else {
    fail(`fallback url = ${parsed[1]?.url}`);
  }

  if (parsed[2]?.title === 'Product Manager' && parsed[2]?.postedAt === undefined) {
    pass('parseEightfoldResponse() reads posting_name as a title fallback and omits postedAt when undated');
  } else {
    fail(`posting_name row = ${JSON.stringify(parsed[2])}`);
  }

  // Degenerate payloads must return [] rather than throw.
  const degenerate = [null, undefined, {}, [], 'nope', { positions: null }, { positions: 'x' }];
  if (degenerate.every((j) => {
    const r = parseEightfoldResponse(j, T, 'X');
    return Array.isArray(r) && r.length === 0;
  })) {
    pass('parseEightfoldResponse() returns [] for null/{}/[]/non-array payloads (no crash)');
  } else {
    fail('parseEightfoldResponse() should return [] for degenerate payloads');
  }

  // ── fetch: pagination, page-size cap, redirect:"error" ──────────────
  const full = (n, offset) => Array.from({ length: n }, (_, i) => ({
    id: offset + i, name: `Role ${offset + i}`, location: 'Berlin,Germany',
  }));
  const { calls, ctx } = mockCtx({
    0: { count: 25, positions: full(10, 0) },
    10: { count: 25, positions: full(10, 10) },
    20: { count: 25, positions: full(5, 20) },   // short page → stop
  });
  const jobs = await ef.fetch({ name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers' }, ctx);

  if (calls.length === 3 && jobs.length === 25) {
    pass('eightfold.fetch() paginates by start= and aggregates (3 pages → 25 jobs)');
  } else {
    fail(`pagination: ${calls.length} requests, ${jobs.length} jobs (expected 3 / 25)`);
  }

  // The server caps a page at 10 regardless of what `num` asks for, so
  // pagination is mandatory rather than an optimization.
  if (calls.every((c) => new URL(c.url).searchParams.get('num') === '10')) {
    pass('eightfold.fetch() requests num=10 — the server caps a page at 10 regardless');
  } else {
    fail(`page size: ${calls.map((c) => new URL(c.url).searchParams.get('num')).join(',')}`);
  }

  if (calls.every((c) => c.opts?.redirect === 'error')) {
    pass('eightfold.fetch() passes redirect:"error" on every page (SSRF via redirect)');
  } else {
    fail(`redirect option: ${JSON.stringify(calls.map((c) => c.opts?.redirect))}`);
  }

  if (calls.every((c) => c.opts?.headers?.['User-Agent'] && c.opts.headers.Accept === 'application/json')) {
    pass('eightfold.fetch() sends browser UA + Accept: application/json');
  } else {
    fail(`fetch headers = ${JSON.stringify(calls[0]?.opts?.headers)}`);
  }

  if (calls.every((c) => hostOf(c.url) === 'acme.eightfold.ai')) {
    pass('eightfold.fetch() only ever requests the pinned tenant host');
  } else {
    fail(`hosts requested: ${calls.map((c) => hostOf(c.url)).join(',')}`);
  }

  // An empty board is a valid answer, not an error.
  const empty = mockCtx({ 0: { count: 0, positions: [] } });
  const none = await ef.fetch({ name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers' }, empty.ctx);
  if (Array.isArray(none) && none.length === 0 && empty.calls.length === 1) {
    pass('eightfold.fetch() returns [] after a single request for an empty board');
  } else {
    fail(`empty board: ${none.length} jobs in ${empty.calls.length} requests`);
  }

  // An entry max_pages is an explicit sample: honoured even when the board claims more.
  const bigPages = {};
  for (let s = 0; s <= 500; s += 10) bigPages[s] = { count: 500, positions: full(10, s) };
  const capped = mockCtx(bigPages);
  const cappedJobs = await ef.fetch(
    { name: 'Big', careers_url: 'https://big.eightfold.ai/careers', max_pages: 4 },
    capped.ctx,
  );
  if (capped.calls.length === 4 && cappedJobs.length === 40) {
    pass('eightfold.fetch() honors max_pages on the entry (4 pages → 40 jobs)');
  } else {
    fail(`max_pages: ${capped.calls.length} requests, ${cappedJobs.length} jobs (expected 4 / 40)`);
  }

  // ctx.maxPages is verify-portals.mjs's health-probe hint — it must narrow further.
  const probe = mockCtx(bigPages);
  await ef.fetch({ name: 'Big', careers_url: 'https://big.eightfold.ai/careers' }, { ...probe.ctx, maxPages: 1 });
  if (probe.calls.length === 1) {
    pass('eightfold.fetch() honors the ctx.maxPages probe hint (1 page)');
  } else {
    fail(`ctx.maxPages hint: ${probe.calls.length} requests (expected 1)`);
  }

  // An undetectable entry must throw BEFORE any network call.
  let touched = false;
  try {
    await ef.fetch(
      { name: 'BadCo', careers_url: 'https://example.com/careers' },
      { transport: 'http', fetchText: async () => '', fetchJson: async () => { touched = true; return {}; } },
    );
    fail('eightfold.fetch() should throw for an undetectable entry');
  } catch (e) {
    if (/cannot derive API URL for BadCo/.test(e.message) && !touched) {
      pass('eightfold.fetch() throws "cannot derive API URL" before any request');
    } else {
      fail(`unexpected fetch error / fetchJson called=${touched}: ${e.message}`);
    }
  }
  // ── PCSX tenants: same host, other endpoint ───────────────────────────────
  // Eightfold is moving tenants from /api/apply/v2/jobs to /api/pcsx/search. A
  // migrated tenant answers 403 on the classic path, which this provider used to
  // read as the WAF case: the board returned zero postings on every run, with no
  // error. Microsoft (2,395 postings) was dark for 3+ scans that way.
  const httpErr = (status, message) => Object.assign(new Error(`HTTP ${status}`), { status, body: JSON.stringify({ message }) });
  const pcsxPage = (rows, count) => ({ data: { count, positions: rows } });
  const position = (id, name) => ({ id, name, canonicalPositionUrl: `https://microsoft.eightfold.ai/careers/job/${id}`, locations: ['Redmond, WA'] });
  const TENANT = { name: 'Microsoft', careers_url: 'https://microsoft.eightfold.ai/careers' };
  const recording = (respond) => {
    const calls = [];
    return { calls, ctx: { transport: 'http', sleep: async () => {}, fetchText: async () => { throw new Error('no fetchText'); }, fetchJson: async (url, opts) => { const c = { url, opts, n: calls.length }; calls.push(c); return respond(c); } } };
  };

  // Contract (providers/_paginate.mjs): a full-board page with no positions
  // list is a failed page (the pages read are kept, reported malformed-page), and a re-served page of id-less postings ends on
  // their canonical URLs instead of reading as new rows at every offset.
  const keptPages = async (ctx) => {
    const orig = console.error;
    const lines = [];
    console.error = (...a) => lines.push(a.join(' '));
    try { return { jobs: await ef.fetch(TENANT, ctx), lines }; } finally { console.error = orig; }
  };
  {
    const { ctx } = recording((c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      return start === 0 ? { count: 30, positions: Array.from({ length: 10 }, (_, i) => position(String(i), `Role ${i}`)) } : { positions: null };
    });
    const { jobs, lines } = await keptPages(ctx);
    jobs.length === 10 && jobs.truncated?.reason === 'malformed-page' && lines.some((l) => /no positions list at start=10/.test(l))
      ? pass('eightfold full-board walk refuses a later {positions: null} page (a failed page, never the board\'s end)')
      : fail(`full-board positions:null: ${jobs.length} jobs, ${JSON.stringify(jobs.truncated)}`);
    let n = 0;
    const idless = Array.from({ length: 10 }, (_, i) => ({ name: `Role ${i}`, canonicalPositionUrl: `https://microsoft.eightfold.ai/careers/job/u${i}` }));
    const { ctx: repCtx } = recording(() => { n++; return { positions: idless }; });
    const rep = await ef.fetch(TENANT, repCtx);
    n === 2 && rep.length === 10
      ? pass('eightfold ends on a re-served page of id-less postings (canonical URL progress key)')
      : fail(`id-less re-served page: ${n} requests, ${rep.length} jobs`);
  }

  // v2 403 -> one PCSX probe on the same host -> paging continues on PCSX.
  {
    const { ctx, calls } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      const rows = start === 0 ? Array.from({ length: 10 }, (_, i) => position(String(i), `Role ${i}`)) : [position('90', 'Last Role')];
      return pcsxPage(rows, 11);
    });
    const jobs = await ef.fetch(TENANT, ctx);
    const v2Calls = calls.filter((c) => c.url.includes('/api/apply/v2/jobs'));
    const pcsxCalls = calls.filter((c) => c.url.includes('/api/pcsx/search'));
    jobs.length === 11 && v2Calls.length === 1 && pcsxCalls.length === 2
      ? pass('eightfold switches to /api/pcsx/search after one 403 and pages there (1 v2 + 2 pcsx requests, 11 jobs)')
      : fail(`pcsx switch: ${jobs.length} jobs, ${v2Calls.length} v2 + ${pcsxCalls.length} pcsx requests`);
    pcsxCalls.every((c) => new URL(c.url).hostname === 'microsoft.eightfold.ai' && c.opts?.redirect === 'error')
      ? pass('eightfold PCSX requests stay on the pinned tenant host with redirect:"error"')
      : fail(`pcsx request targets: ${JSON.stringify(pcsxCalls.map((c) => [c.url, c.opts?.redirect]))}`);
    jobs[0]?.title === 'Role 0' && jobs[0]?.company === 'Microsoft' && jobs[0]?.url.includes('/careers/job/0')
      ? pass('eightfold maps PCSX positions through the same Job normalizer as v2')
      : fail(`pcsx mapping: ${JSON.stringify(jobs[0])}`);
  }

  // A classic tenant must never pay for the probe.
  {
    const { ctx, calls } = recording(() => ({ positions: [position('1', 'Classic Role')], count: 1 }));
    const jobs = await ef.fetch({ name: 'Netflix', careers_url: 'https://netflix.eightfold.ai/careers' }, ctx);
    jobs.length === 1 && calls.every((c) => c.url.includes('/api/apply/v2/jobs'))
      ? pass('eightfold makes zero PCSX requests when the classic endpoint answers')
      : fail(`classic tenant made ${calls.length} requests: ${calls.map((c) => c.url).join(' ')}`);
  }

  // Both endpoints refusing is the WAF case, and the ORIGINAL 403 has to survive
  // — a 403 wrapped in a new Error stops reading as a deterministic failure.
  {
    const { ctx } = recording((c) => { throw httpErr(403, c.url.includes('pcsx') ? 'PCSX is not enabled for this user.' : 'Forbidden'); });
    let caught = null;
    await ef.fetch(TENANT, ctx).catch((e) => { caught = e; });
    caught && caught.status === 403 && /HTTP 403/.test(caught.message)
      ? pass('eightfold rethrows the ORIGINAL 403 when PCSX refuses too (WAF case unchanged)')
      : fail(`double-403: ${caught && caught.message} status=${caught && caught.status}`);
  }

  // Any OTHER probe failure is reported as itself. Swapping in the v2 403 turned a
  // busy (429), broken (5xx) or unreachable PCSX endpoint into what reads as a
  // deterministic WAF block (CodeRabbit, #4297).
  for (const [label, probeErr] of [
    ['a 500', httpErr(500, 'Internal Server Error')],
    ['a 429', httpErr(429, 'slow down')],
    ['a network error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })],
  ]) {
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      throw probeErr;
    });
    let caught = null;
    await ef.fetch(TENANT, ctx).catch((e) => { caught = e; });
    caught === probeErr
      ? pass(`eightfold surfaces ${label} on the PCSX probe as itself, not as the v2 403`)
      : fail(`pcsx probe ${label}: got ${caught && caught.message} status=${caught && caught.status}`);
  }

  // A later PCSX page that decodes to null must fail with the descriptive error,
  // not a TypeError from `'positions' in null`.
  {
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      return start === 0 ? pcsxPage(Array.from({ length: 10 }, (_, i) => position(String(i), `R${i}`)), 25) : null;
    });
    const { jobs, lines } = await keptPages(ctx);
    jobs.length === 10 && jobs.truncated?.reason === 'malformed-page' && lines.some((l) => /unrecognized \/api\/pcsx\/search body at start=10/.test(l))
      ? pass('eightfold reports a null PCSX page as an unrecognized body, not a TypeError')
      : fail(`null pcsx page: ${jobs.length} jobs, ${lines}`);
  }

  // Only the first page decides the API. A 403 after v2 has served pages is an
  // ordinary error: probing PCSX then would splice two endpoints' orderings
  // into one walk (CodeRabbit, #4297).
  {
    const { ctx, calls } = recording((c) => {
      if (c.url.includes('/api/pcsx/search')) return pcsxPage([position('99', 'Should not appear')], 1);
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      if (start === 0) return { positions: Array.from({ length: 10 }, (_, i) => position(String(i), `R${i}`)), count: 30 };
      throw httpErr(403, 'Forbidden');
    });
    const { jobs } = await keptPages(ctx);
    jobs.length === 10 && jobs.truncated?.reason === 'fetch-error' && calls.every((c) => c.url.includes('/api/apply/v2/jobs'))
      ? pass('eightfold treats a 403 after page 0 as an error and never probes PCSX mid-walk')
      : fail(`mid-walk 403: ${jobs.length} jobs, ${JSON.stringify(jobs.truncated)} urls=${[...new Set(calls.map((c) => c.url.split('?')[0]))].join(' ')}`);
  }

  // A 200 from PCSX that is not a PCSX page means the endpoint moved again.
  {
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      return { message: 'hello' };
    });
    let msg = '';
    await ef.fetch(TENANT, ctx).catch((e) => { msg = e.message; });
    /neither API is readable/.test(msg)
      ? pass('eightfold throws when the PCSX body is unrecognizable instead of returning zero jobs')
      : fail(`unrecognized pcsx body error: ${JSON.stringify(msg)}`);
  }

  // A `data` envelope without a positions array is equally unrecognizable — an
  // empty board and a changed schema must not look the same.
  {
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      return { data: { count: 5 } };
    });
    let msg = '';
    await ef.fetch(TENANT, ctx).catch((e) => { msg = e.message; });
    /neither API is readable/.test(msg)
      ? pass('eightfold throws when the PCSX data envelope carries no positions array')
      : fail(`pcsx data-without-positions error: ${JSON.stringify(msg)}`);
  }

  // A 429 is transient, not a migration signal: no PCSX probe, and the pages
  // already collected survive with a loud "partial" warning.
  {
    const { ctx, calls } = recording((c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      if (start === 0) return { positions: Array.from({ length: 10 }, (_, i) => position(String(i), `R${i}`)), count: 500 };
      throw httpErr(429, 'slow down');
    });
    const jobs = await ef.fetch(TENANT, ctx);
    jobs.length === 10 && calls.every((c) => c.url.includes('/api/apply/v2/jobs'))
      ? pass('eightfold keeps collected pages on a mid-walk 429 and never probes PCSX for it')
      : fail(`429 handling: ${jobs.length} jobs, urls=${[...new Set(calls.map((c) => c.url.split('?')[0]))].join(' ')}`);
  }

  // A rate limit is a request to slow down, not a signal that the board ended
  // (#6633): the walk waits, doubles its page delay per 429, and asks for the
  // same page again — and the board completes. This fixture's 429s carry NO
  // Retry-After on purpose: fetchJsonWithRetry only absorbs a 429 whose
  // Retry-After lands inside its own clamp window (a missing or out-of-window
  // one is handed to the walk, see the isRetryable contract in eightfold.mjs),
  // so with it absent every 429 reaches the walk-level retry this test is
  // about. With a Retry-After of 7s the inner retry recovered the request
  // itself (two 7s waits) and the walk-level path never ran — santifer's
  // catch on the previous version of this test.
  {
    const waits = [];
    const calls = [];
    let failures = 2;
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        calls.push(url);
        if (failures > 0) {
          failures -= 1;
          throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}' });
        }
        const start = Number(new URL(url).searchParams.get('start') || 0);
        return start === 0
          ? { positions: Array.from({ length: 10 }, (_, i) => position(String(i), `R${i}`)), count: 12 }
          : { positions: [position('10', 'R10'), position('11', 'R11')], count: 12 };
      },
    };
    // Page 1's request 429s twice and is retried at walk level before it
    // succeeds; page 2 then succeeds on its first try: 4 list requests for
    // 12 postings. A broken walk-level retry (no re-ask of the same page)
    // fails here: the board comes back partial or the fetch throws.
    const jobs = await ef.fetch(TENANT, ctx);
    jobs.length === 12 && calls.length === 4
      ? pass('eightfold waits out a mid-walk 429 within its patience budget and completes the board')
      : fail(`429 patience: jobs=${Array.isArray(jobs) ? jobs.length : jobs} calls=${calls.length} waits=${waits.join(',')}`);
    // Three waits: two walk-level retry waits, then the page delay before
    // page 2. No 7s-scale wait: the inner retry never ran (no Retry-After to
    // honor), which is exactly what routes these 429s to the walk level.
    // Each walk-level wait is at least the page delay current at that 429:
    // the delay doubles per 429 (250 -> 500 -> 1000), and a Retry-After-free
    // retry is never sooner than that pace.
    waits.length === 3
      && waits[0] >= 500 && waits[0] < 7000
      && waits[1] >= 1000 && waits[1] < 7000
      && waits[2] === 1000
      ? pass('eightfold walk-level retry waits honor the doubled page delay')
      : fail(`429 walk-level waits: ${waits.join(',')}`);
  }

  // Review follow-ups for #8629. A ctx whose list pages answer 429 on demand.
  const pageOf = (url, n = 10) => {
    const start = Number(new URL(url).searchParams.get('start') || 0);
    return { positions: Array.from({ length: n }, (_, i) => position(String(start + i), `R${start + i}`)), count: 1000 };
  };
  {
    // A 429 that fetchJsonWithRetry recovers from inside one request still
    // slows the walk: every page after the first 429s once, then succeeds.
    const waits = [];
    const seen429 = new Set();
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        const start = Number(new URL(url).searchParams.get('start') || 0);
        if (start > 0 && !seen429.has(start)) {
          seen429.add(start);
          throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter: '7' });
        }
        return pageOf(url);
      },
    };
    await ef.fetch({ ...TENANT, max_pages: 12 }, ctx).catch(() => {});
    const pacing = waits.filter((w) => w < 7000);
    pacing[0] === 250 && pacing[1] === 500 && pacing[2] === 1000
      ? pass('eightfold slows down after a 429 that was retried and recovered inside one request')
      : fail(`recovered-429 pacing: ${pacing.join(',')}`);
    // ...and the slowdown stops doubling at 8x the base delay.
    Math.max(...pacing) === 2000
      ? pass('eightfold caps the 429 slowdown at 8x the base page delay')
      : fail(`pacing cap: max ${Math.max(...pacing)} of ${pacing.join(',')}`);
  }
  {
    // Retry-After waits inside fetchJsonWithRetry are charged to the same
    // 5-minute board budget as the walk-level waits.
    const waits = [];
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        if (Number(new URL(url).searchParams.get('start') || 0) > 0) {
          throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter: '16' });
        }
        return pageOf(url);
      },
    };
    const jobs = await ef.fetch(TENANT, ctx).catch((e) => e);
    const patience = waits.filter((w) => w >= 1000).reduce((a, b) => a + b, 0);
    Array.isArray(jobs) && jobs.length === 10 && patience <= 5 * 60 * 1000
      ? pass('eightfold bills inner and walk-level 429 waits to one 5-minute budget and keeps the pages read')
      : fail(`429 budget: ${Array.isArray(jobs) ? jobs.length : jobs} jobs, ${patience}ms waited`);
  }
  {
    // A board whose watchdog fired must not sit out a walk-level wait.
    const { withAbortScope } = await import(pathToFileURL(join(ROOT, 'providers/_connection-scope.mjs')).href);
    const controller = new AbortController();
    const ctx = {
      transport: 'http',
      sleep: (ms) => (ms >= 7000 ? new Promise(() => {}) : Promise.resolve()),
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        if (Number(new URL(url).searchParams.get('start') || 0) > 0) {
          throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter: '7' });
        }
        return pageOf(url);
      },
    };
    setTimeout(() => controller.abort(), 20);
    const settled = await Promise.race([
      withAbortScope(controller.signal, () => ef.fetch(TENANT, ctx)).then(() => 'done', () => 'done'),
      new Promise((r) => setTimeout(() => r('hung'), 1500)),
    ]);
    settled === 'done'
      ? pass('eightfold stops waiting out a 429 once the board is aborted')
      : fail('eightfold kept sleeping through a board abort');
  }
  {
    // A transient failure that outlasts the patience budget keeps the pages
    // already read and marks the board partial; with nothing read it throws.
    const mk = (okPages) => ({
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        if (Number(new URL(url).searchParams.get('start') || 0) / 10 < okPages) return pageOf(url);
        throw Object.assign(new Error('HTTP 503'), { status: 503, body: '{}' });
      },
    });
    const origError = console.error;
    console.error = () => {};
    let kept; let firstPage;
    try {
      kept = await ef.fetch(TENANT, mk(1)).catch((e) => e);
      firstPage = await ef.fetch(TENANT, mk(0)).then(() => null, (e) => e);
    } finally {
      console.error = origError;
    }
    Array.isArray(kept) && kept.length === 10 && kept.eightfoldTruncated === true
      ? pass('eightfold keeps the pages it read when a 5xx outlasts the retry budget, and marks the board partial')
      : fail(`5xx after budget: ${Array.isArray(kept) ? `${kept.length} jobs` : kept}`);
    firstPage instanceof Error && firstPage.status === 503
      ? pass('eightfold still throws when the very first page fails with a 5xx')
      : fail(`first-page 503: ${firstPage}`);
  }
  {
    // A 200 whose body is not JSON is not transient: no retries, no budget spent.
    let calls = 0;
    const waits = [];
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        calls += 1;
        if (Number(new URL(url).searchParams.get('start') || 0) > 0) throw new SyntaxError('Unexpected token < in JSON');
        return pageOf(url);
      },
    };
    const { jobs } = await keptPages(ctx);
    jobs.length === 10 && jobs.truncated?.reason === 'fetch-error' && calls === 2 && waits.every((w) => w <= 250)
      ? pass('eightfold does not retry or spend budget on a malformed JSON body')
      : fail(`malformed JSON: ${jobs.length} jobs, ${calls} calls, waits=${waits.join(',')}`);
  }
  {
    // Retry-After longer than the request-level clamp is honored as the minimum
    // wait (v2 clamps to 32s inside fetchJsonWithRetry).
    const waits = [];
    let calls = 0;
    let limited = false;
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        calls += 1;
        if (Number(new URL(url).searchParams.get('start') || 0) > 0 && !limited) {
          limited = true;
          throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter: '60' });
        }
        return pageOf(url, Number(new URL(url).searchParams.get('start') || 0) > 0 ? 2 : 10);
      },
    };
    const jobs = await ef.fetch(TENANT, ctx).catch((e) => e);
    Array.isArray(jobs) && jobs.length === 12 && calls === 3 && Math.max(...waits) >= 60000
      ? pass('eightfold waits at least the full Retry-After when it exceeds the request-level clamp')
      : fail(`Retry-After 60: ${Array.isArray(jobs) ? jobs.length : jobs} jobs, ${calls} calls, waits=${waits.join(',')}`);
  }
  {
    // Page 2 fails once with the given error, then succeeds; returns what the
    // walk did about it.
    const page2Fails = async (makeErr) => {
      const waits = [];
      let calls = 0;
      let failed = false;
      const ctx = {
        transport: 'http',
        sleep: async (ms) => { waits.push(ms); },
        fetchText: async () => { throw new Error('no fetchText'); },
        fetchJson: async (url) => {
          calls += 1;
          const start = Number(new URL(url).searchParams.get('start') || 0);
          if (start > 0 && !failed) { failed = true; throw makeErr(); }
          return pageOf(url, start > 0 ? 2 : 10);
        },
      };
      const origError = console.error;
      console.error = () => {};
      let jobs;
      try { jobs = await ef.fetch(TENANT, ctx).catch((e) => e); } finally { console.error = origError; }
      return { jobs, waits, calls };
    };
    {
      // Retry-After on a 503 is honored in full too, not clamped by the request-level retry.
      const r = await page2Fails(() => Object.assign(new Error('HTTP 503'), { status: 503, body: '{}', retryAfter: '60' }));
      Array.isArray(r.jobs) && r.jobs.length === 12 && r.calls === 3 && Math.max(...r.waits) >= 60000
        ? pass('eightfold honors a long Retry-After on a 5xx as the minimum wait')
        : fail(`503 Retry-After 60: ${Array.isArray(r.jobs) ? r.jobs.length : r.jobs} jobs, ${r.calls} calls, waits=${r.waits.join(',')}`);
    }
    {
      // A Cloudflare challenge served as a 429 is not throttling: stop, keep page 1.
      const r = await page2Fails(() => Object.assign(new Error('HTTP 429 (Cloudflare challenge, cf-mitigated: challenge)'), { status: 429, body: '{}', cfMitigated: 'challenge' }));
      Array.isArray(r.jobs) && r.jobs.length === 10 && r.jobs.eightfoldTruncated === true && r.calls === 2 && r.waits.every((w) => w <= 250)
        ? pass('eightfold stops the walk on a Cloudflare challenge instead of waiting it out')
        : fail(`challenge: ${Array.isArray(r.jobs) ? r.jobs.length : r.jobs} jobs, ${r.calls} calls, waits=${r.waits.join(',')}`);
    }
    {
      // Retry-After: 0 must not mean an immediate retry once the walk has slowed down.
      const r = await page2Fails(() => Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter: '0' }));
      // One wait covers the replay: the page delay is not slept a second time.
      Array.isArray(r.jobs) && r.jobs.length === 12 && r.calls === 3 && r.waits[1] >= 500 && r.waits.length === 2
        ? pass('eightfold waits at least the slowed page delay before retrying a 429 with Retry-After: 0')
        : fail(`Retry-After 0: ${Array.isArray(r.jobs) ? r.jobs.length : r.jobs} jobs, ${r.calls} calls, waits=${r.waits.join(',')}`);
    }
  }
  {
    // A 429 with no Retry-After still waits the slowed page delay: pages 2-4 each
    // 429 once (recovered inside the request), pushing the delay to its 2000 ms
    // cap, then page 5 429s with no header at all.
    const waits = [];
    let marker = -1;
    const failedOnce = new Set();
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async (url) => {
        const start = Number(new URL(url).searchParams.get('start') || 0);
        if (start >= 10 && !failedOnce.has(start)) {
          failedOnce.add(start);
          if (start === 40) {
            marker = waits.length;
            throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}' });
          }
          throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter: '7' });
        }
        return pageOf(url, start >= 50 ? 2 : 10);
      },
    };
    const jobs = await ef.fetch({ ...TENANT, max_pages: 6 }, ctx).catch((e) => e);
    Array.isArray(jobs) && marker > 0 && waits[marker] >= 2000
      ? pass('eightfold waits the slowed page delay before retrying a 429 that has no Retry-After')
      : fail(`no Retry-After: ${Array.isArray(jobs) ? jobs.length : jobs} jobs, wait after failure ${waits[marker]}, waits=${waits.join(',')}`);
  }
  {
    // A body that fails validation is not a transient request failure.
    let calls = 0;
    const waits = [];
    const ctx = {
      transport: 'http',
      sleep: async (ms) => { waits.push(ms); },
      fetchText: async () => { throw new Error('no fetchText'); },
      fetchJson: async () => { calls += 1; return {}; },
    };
    const entry = { ...TENANT, eightfold: { queries: ['data engineer'] } };
    await ef.fetch(entry, ctx).catch(() => {});
    calls === 1 && waits.length === 0
      ? pass('eightfold does not wait out and retry a body that fails validation')
      : fail(`validation error retried: ${calls} calls, waits=${waits.join(',')}`);
  }

  // PCSX names its fields differently from v2. These keys are a live
  // /api/pcsx/search position (careers.qualcomm.com, 2026-10-07): postedTs and
  // atsJobId, never v2's t_create / ats_job_id / canonicalPositionUrl. Fed
  // through unmapped, every PCSX posting lost its date, so max_posting_age_days
  // and --since let it through as "unknown age".
  {
    const live = {
      id: 446718021620, name: 'Strategy Manager', displayJobId: '3089231', atsJobId: 3089231,
      locations: ['San Diego, California, United States of America'], standardizedLocations: ['San Diego, CA, US'],
      postedTs: 1791331200, creationTs: 1791244800, positionUrl: '/careers/job/446718021620',
      department: 'Strategy', isHot: 0, locationFlexibility: null, workLocationOption: 'onsite', solrScore: 1, stars: 0,
    };
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      return pcsxPage([live], 1);
    });
    const [j] = await ef.fetch(TENANT, ctx);
    j?.postedAt === 1791331200 * 1000
      && j?.url === 'https://microsoft.eightfold.ai/careers?pid=446718021620'
      && j?.title === 'Strategy Manager'
      ? pass('eightfold maps PCSX-native postedTs to postedAt and keeps the ?pid= URL form')
      : fail(`pcsx-native fields dropped: ${JSON.stringify(j)}`);
  }

  // A 429 on the FIRST page has collected nothing, so returning [] would be the
  // silent empty board this provider exists to prevent. It must throw.
  {
    const { ctx, calls } = recording(() => { throw httpErr(429, 'slow down'); });
    let caught = null; let jobs = null;
    try { jobs = await ef.fetch(TENANT, ctx); } catch (e) { caught = e; }
    caught?.status === 429 && jobs === null && calls.every((c) => c.url.includes('/api/apply/v2/jobs'))
      ? pass('eightfold rethrows a first-page 429 instead of returning an empty board')
      : fail(`first-page 429: jobs=${JSON.stringify(jobs)} caught=${caught && caught.status}`);
  }

  // Multi-brand tenants select their board with domain=; PCSX needs it as much
  // as v2 does, or the walk reads the tenant's default brand.
  {
    const { ctx, calls } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      return pcsxPage([position('1', 'Brand Role')], 1);
    });
    await ef.fetch({ name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers?domain=brand.example' }, ctx);
    const pcsx = calls.filter((c) => c.url.includes('/api/pcsx/search'));
    pcsx.length > 0 && pcsx.every((c) => new URL(c.url).searchParams.get('domain') === 'brand.example')
      ? pass('eightfold forwards domain= on PCSX requests (multi-brand tenants)')
      : fail(`pcsx domain: ${pcsx.map((c) => c.url).join(' ')}`);
  }

  // A PCSX probe that 404s means PCSX is simply not there, so the v2 403 is the
  // real story (a WAF or datacenter-IP block). Surfacing the probe's 404 instead
  // read as "board gone" to dead-boards.mjs, which skips a board after 3 misses.
  {
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Forbidden');
      throw httpErr(404, 'Not Found');
    });
    let caught = null;
    try { await ef.fetch(TENANT, ctx); } catch (e) { caught = e; }
    caught?.status === 403
      ? pass('eightfold reports the v2 403 (a block), not the probe 404, when PCSX is absent')
      : fail(`pcsx-absent error status: ${caught && caught.status}`);
  }

  // A board cut short by a 429 is tagged on the returned array (the
  // workdayTruncated / adpTruncated convention), so callers can tell a partial
  // board from a complete one instead of reading only a console line.
  {
    const { ctx } = recording((c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      if (start === 0) return { positions: Array.from({ length: 10 }, (_, i) => position(String(i), `R${i}`)), count: 500 };
      throw httpErr(429, 'slow down');
    });
    const jobs = await ef.fetch(TENANT, ctx);
    const complete = await ef.fetch(TENANT, recording(() => ({ positions: [position('1', 'Only')], count: 1 })).ctx);
    jobs.length === 10 && jobs.eightfoldTruncated === true && complete.eightfoldTruncated === undefined
      ? pass('eightfold tags a 429-truncated board eightfoldTruncated, and only that board')
      : fail(`truncation tag: partial=${jobs.eightfoldTruncated} complete=${complete.eightfoldTruncated}`);
  }

  // An entry max_pages sample cuts a board short exactly like a 429 does, so it
  // is tagged the same way. A board that ends under the limit, or one the
  // caller deliberately probes with ctx.maxPages, must stay untagged.
  {
    const page = (start) => Array.from({ length: 10 }, (_, i) => position(String(start + i), `R${start + i}`));
    const walk = (c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      return { positions: page(start), count: 45 };
    };
    const capped = await ef.fetch({ ...TENANT, max_pages: 2 }, recording(walk).ctx);
    const roomy = await ef.fetch({ ...TENANT, max_pages: 10 }, recording((c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      return { positions: start < 40 ? page(start) : page(start).slice(0, 5), count: 45 };
    }).ctx);
    capped.length === 20 && capped.eightfoldTruncated === true && roomy.length === 45 && roomy.eightfoldTruncated === undefined
      ? pass('eightfold tags a board sampled by max_pages eightfoldTruncated, and not a complete one')
      : fail(`max_pages tag: capped=${capped.length}/${capped.eightfoldTruncated} roomy=${roomy.length}/${roomy.eightfoldTruncated}`);

    // A response with no `count`: a walk that stops at max_pages on a full page
    // is still a sample, warned about and tagged; a short page at the limit is
    // still the board's own end.
    const noCountErrors = [];
    const errorBefore = console.error;
    console.error = (...args) => { noCountErrors.push(args.join(' ')); };
    let noCount;
    let noCountShort;
    try {
      noCount = await ef.fetch({ ...TENANT, max_pages: 2 }, recording((c) => ({ positions: page(Number(new URL(c.url).searchParams.get('start') || 0)) })).ctx);
      noCountShort = await ef.fetch({ ...TENANT, max_pages: 2 }, recording((c) => {
        const start = Number(new URL(c.url).searchParams.get('start') || 0);
        return { positions: start < 10 ? page(start) : page(start).slice(0, 5) };
      }).ctx);
    } finally {
      console.error = errorBefore;
    }
    noCount.length === 20 && noCount.eightfoldTruncated === true && noCountShort.length === 15 && noCountShort.eightfoldTruncated === undefined
      && noCountErrors.length === 1 && /Microsoft partly read \(entry-limit, 20 read\)/.test(noCountErrors[0])
      ? pass('eightfold warns and tags a max_pages sample when the response gives no count, and not a short last page')
      : fail(`no-count cut: capped=${noCount?.length}/${noCount?.eightfoldTruncated} short=${noCountShort?.length}/${noCountShort?.eightfoldTruncated} errors=${JSON.stringify(noCountErrors)}`);

    // A reported count above what the board serves is not a cut either: a walk
    // that ends on a short page before max_pages is the board's own end, since
    // `count` is the pre-filter total on some tenants.
    const shortErrors = [];
    console.error = (...args) => { shortErrors.push(args.join(' ')); };
    let countShort;
    try {
      countShort = await ef.fetch({ ...TENANT, max_pages: 2 }, recording((c) => {
        const start = Number(new URL(c.url).searchParams.get('start') || 0);
        return { positions: start < 10 ? page(start) : page(start).slice(0, 5), count: 500 };
      }).ctx);
    } finally {
      console.error = errorBefore;
    }
    countShort.length === 15 && countShort.eightfoldTruncated === undefined && shortErrors.length === 0
      ? pass('eightfold does not report a max_pages cut when the board ends on a short page under its count')
      : fail(`short page under count: ${countShort?.length}/${countShort?.eightfoldTruncated} errors=${JSON.stringify(shortErrors)}`);

    // A probe never reports a max_pages cut (#7180), whichever cap limited the
    // walk: a ctx.maxPages below, equal to or above max_pages warns nothing and
    // tags nothing. With max_pages: 1 an equal probe is every probe.
    const errors = [];
    const origError = console.error;
    console.error = (...args) => { errors.push(args.join(' ')); };
    const probeAt = async (maxPages) => {
      const jobs = await ef.fetch({ ...TENANT, max_pages: 2 }, { ...recording(walk).ctx, maxPages });
      return { jobs, warned: errors.splice(0).filter((e) => /partly read/.test(e)).length };
    };
    let below, equal, above;
    try {
      below = await probeAt(1);
      equal = await probeAt(2);
      above = await probeAt(3);
    } finally {
      console.error = origError;
    }
    below.jobs.length === 10 && below.jobs.eightfoldTruncated === undefined && below.warned === 0
      ? pass('eightfold neither tags nor warns when a probe below max_pages stops the walk')
      : fail(`probe below max_pages: ${below.jobs.length} jobs, tag=${below.jobs.eightfoldTruncated}, warnings=${below.warned}`);
    [equal, above].every((r) => r.jobs.length === 20 && r.jobs.eightfoldTruncated === undefined && r.warned === 0)
      ? pass('eightfold neither tags nor warns when a probe at or above max_pages ends at the cap')
      : fail(`probe at/above max_pages: equal=${equal.jobs.eightfoldTruncated}/${equal.warned} above=${above.jobs.eightfoldTruncated}/${above.warned}`);
  }

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs).
  // The walk used to stop at 200 pages (2,000 postings) unless the entry raised
  // max_pages, up to 1,000 pages: a 2,083-posting tenant was cut at 2,000.
  {
    const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
    const board = (TOTAL, { reportCount = true } = {}) => recording((c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      const n = Math.max(0, Math.min(10, TOTAL - start));
      const positions = Array.from({ length: n }, (_, i) => position(String(start + i), `R${start + i}`));
      return reportCount ? { positions, count: TOTAL } : { positions };
    });
    const errs = [];
    const before = console.error;
    console.error = (...a) => { errs.push(a.join(' ')); };
    try {
      // 6,005 postings: 3x the old default, read whole; the short last page ends it.
      let b = board(6005);
      let jobs = await ef.fetch(TENANT, b.ctx);
      jobs.length === 6005 && new Set(jobs.map((j) => j.url)).size === 6005 && b.calls.length === 601
        && !boardTruncation(jobs) && jobs.eightfoldTruncated === undefined && errs.length === 0
        ? pass('eightfold reads a 6,005-posting board whole (old default: 2,000) in 601 requests, unmarked')
        : fail(`big board: ${jobs.length} jobs in ${b.calls.length} requests, t=${JSON.stringify(boardTruncation(jobs))}, errs=${JSON.stringify(errs)}`);

      // 12,000 postings, whole pages, no count: past the old 1,000-page ceiling;
      // the empty page past the end ends it.
      errs.length = 0;
      b = board(12000, { reportCount: false });
      jobs = await ef.fetch(TENANT, b.ctx);
      jobs.length === 12000 && b.calls.length === 1201 && !boardTruncation(jobs) && errs.length === 0
        ? pass('eightfold reads a 12,000-posting board with no count whole (old ceiling: 10,000), ending on the empty page')
        : fail(`no-count huge board: ${jobs.length} jobs in ${b.calls.length} requests`);

      // An overstated count never keeps the walk going, nor ends it early.
      errs.length = 0;
      b = recording((c) => {
        const start = Number(new URL(c.url).searchParams.get('start') || 0);
        const n = Math.max(0, Math.min(10, 2500 - start));
        return { positions: Array.from({ length: n }, (_, i) => position(String(start + i), `R${start + i}`)), count: 1000 };
      });
      jobs = await ef.fetch(TENANT, b.ctx);
      jobs.length === 2500 && b.calls.length === 251 && !boardTruncation(jobs)
        ? pass('eightfold reads past an understated count to the board\'s own end (2,500 rows, count 1,000)')
        : fail(`understated count: ${jobs.length} jobs in ${b.calls.length} requests`);

      // A server that ignores `start` ends on a page of ids already seen.
      b = recording(() => ({ positions: Array.from({ length: 10 }, (_, i) => position(String(i), `R${i}`)), count: 5000 }));
      jobs = await ef.fetch(TENANT, b.ctx);
      jobs.length === 10 && b.calls.length === 2 && boardTruncation(jobs)?.reason === 'repeated-page'
        ? pass('eightfold ends a walk whose server ignores start on a page of already-seen ids, reported partial while count says more')
        : fail(`start ignored: ${jobs.length} jobs in ${b.calls.length} requests`);

      // A probe reads one page of a big board, silently.
      errs.length = 0;
      b = board(6005);
      jobs = await ef.fetch(TENANT, { ...b.ctx, maxPages: 1 });
      jobs.length === 10 && b.calls.length === 1 && !boardTruncation(jobs) && errs.length === 0
        ? pass('eightfold probe (ctx.maxPages: 1) reads one page of a big board, silently')
        : fail(`probe big board: ${jobs.length} jobs in ${b.calls.length} requests, errs=${JSON.stringify(errs)}`);

      // An entry max_pages / max_jobs is a reported sample (entry-limit).
      errs.length = 0;
      b = board(6005);
      jobs = await ef.fetch({ ...TENANT, max_pages: 3 }, b.ctx);
      boardTruncation(jobs)?.reason === 'entry-limit' && jobs.length === 30 && b.calls.length === 3
        && errs.length === 1 && /Microsoft partly read \(entry-limit, 30 of 6005\)/.test(errs[0])
        ? pass('eightfold entry max_pages is a reported entry-limit sample (30 of 6005)')
        : fail(`entry limit: ${jobs.length} jobs in ${b.calls.length}, t=${JSON.stringify(boardTruncation(jobs))}, errs=${JSON.stringify(errs)}`);
      errs.length = 0;
      b = board(6005);
      jobs = await ef.fetch({ ...TENANT, max_jobs: 25 }, b.ctx);
      boardTruncation(jobs)?.reason === 'entry-limit' && jobs.length === 25 && errs.length === 1
        ? pass('eightfold entry max_jobs is a reported entry-limit sample')
        : fail(`entry max_jobs: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}`);
    } finally {
      console.error = before;
    }
  }

  // PCSX pages are paced for PCSX: Microsoft's edge 429s a walk at the v2
  // spacing, so PCSX pages wait longer between requests than v2 pages do.
  {
    const sleeps = [];
    const { ctx } = recording((c) => {
      if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      return pcsxPage(start === 0 ? Array.from({ length: 10 }, (_, i) => position(String(i), `P${i}`)) : [position('99', 'Last')], 11);
    });
    ctx.sleep = async (ms) => { sleeps.push(ms); };
    const v2Sleeps = [];
    const v2 = recording((c) => {
      const start = Number(new URL(c.url).searchParams.get('start') || 0);
      return { positions: start === 0 ? Array.from({ length: 10 }, (_, i) => position(String(i), `V${i}`)) : [position('99', 'Last')], count: 11 };
    });
    v2.ctx.sleep = async (ms) => { v2Sleeps.push(ms); };
    await ef.fetch(TENANT, ctx);
    await ef.fetch(TENANT, v2.ctx);
    sleeps.length === 1 && v2Sleeps.length === 1 && sleeps[0] > v2Sleeps[0]
      ? pass(`eightfold paces PCSX pages slower than v2 pages (${sleeps[0]}ms vs ${v2Sleeps[0]}ms)`)
      : fail(`pcsx pacing: pcsx=${JSON.stringify(sleeps)} v2=${JSON.stringify(v2Sleeps)}`);
  }

  // ── eightfold.queries: opt-in keyword search (#7792) ─────────────────────
  // A large tenant's full walk is long enough for Eightfold's edge to 429 it
  // partway. An entry may list search terms instead: one walk per query, the
  // results deduped by posting id, and the board reported as read by keyword.
  {
    const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
    const { resolveSearch, buildPcsxUrl } = mod;
    const params = (c) => new URL(c.url).searchParams;
    const startOf = (c) => Number(params(c).get('start') || 0);
    const rows = (list) => list.map((id) => position(String(id), `Role ${id}`));
    const ids = (from, n) => Array.from({ length: n }, (_, i) => from + i);
    const quiet = async (fn) => {
      const errors = [];
      const before = console.error;
      console.error = (...args) => { errors.push(args.join(' ')); };
      try {
        return { result: await fn(), errors };
      } finally {
        console.error = before;
      }
    };

    // The default is unchanged: no eightfold block means a full walk with no
    // search parameters and no query scope.
    {
      const { ctx, calls } = recording(() => ({ positions: rows([1, 2]), count: 2 }));
      const jobs = await ef.fetch(TENANT, ctx);
      calls.length === 1 && !params(calls[0]).has('query') && !params(calls[0]).has('location')
        && jobs.length === 2 && jobs.queryScope === undefined
        ? pass('eightfold without eightfold.queries walks the full board with no query/location and no queryScope (#7792)')
        : fail(`default walk: ${calls.map((c) => c.url).join(' ')} scope=${JSON.stringify(jobs.queryScope)}`);

      // The cross-query dedupe is scoped to query runs. Within one walk the
      // pagination helper keeps a posting a later page repeats once (it is the
      // same posting; scan.mjs dedupes by URL anyway), and the repeat does not
      // end the walk while the page still holds a new id.
      const repeat = recording((c) => ({ positions: startOf(c) === 0 ? rows(ids(1, 10)) : rows([10, 11]), count: 12 }));
      const walked = await ef.fetch(TENANT, repeat.ctx);
      walked.length === 11 && new Set(walked.map((j) => j.url)).size === 11 && repeat.calls.length === 2
        ? pass('eightfold\'s full walk keeps a posting a later page repeats once, and reads on past it (#7792)')
        : fail(`default walk repeat: ${walked.length} jobs in ${repeat.calls.length} calls (expected 11 in 2)`);
    }

    // Multi-query run: each query is its own paginated walk, and a posting both
    // queries return appears once.
    {
      const boards = {
        'data engineer': { count: 15, pages: { 0: rows(ids(1, 10)), 10: rows(ids(11, 5)) } },
        'product designer': { count: 12, pages: { 0: rows([3, 4, ...ids(100, 8)]), 10: rows([108, 109]) } },
      };
      const { ctx, calls } = recording((c) => {
        const b = boards[params(c).get('query')];
        return { positions: b.pages[startOf(c)] ?? [], count: b.count };
      });
      const entry = { ...TENANT, eightfold: { queries: ['data engineer', 'product designer'], location: 'United States' } };
      const jobs = await ef.fetch(entry, ctx);
      const asked = calls.map((c) => `${params(c).get('query')}@${startOf(c)}`);
      const unique = new Set(jobs.map((j) => j.externalId));
      JSON.stringify(asked) === JSON.stringify(['data engineer@0', 'data engineer@10', 'product designer@0', 'product designer@10'])
        ? pass('eightfold walks each eightfold.queries entry with its own start= pagination (#7792)')
        : fail(`multi-query requests: ${JSON.stringify(asked)}`);
      jobs.length === 25 && unique.size === 25 && jobs.filter((j) => j.externalId === '3').length === 1
        ? pass('eightfold dedupes postings by id across queries (27 rows, 2 shared -> 25 jobs) (#7792)')
        : fail(`dedupe: ${jobs.length} jobs, ${unique.size} unique ids`);
      calls.every((c) => params(c).get('location') === 'United States' && c.opts?.redirect === 'error' && hostOf(c.url) === 'microsoft.eightfold.ai')
        ? pass('eightfold sends eightfold.location on every query request, on the pinned host with redirect:"error" (#7792)')
        : fail(`location/host/redirect: ${calls.map((c) => c.url).join(' ')}`);
      jobs.queryScope?.config === 'eightfold.queries'
        && JSON.stringify(jobs.queryScope.queries) === JSON.stringify(['data engineer', 'product designer'])
        && jobs.eightfoldTruncated === undefined
        ? pass('eightfold reports a query run as queryScope eightfold.queries, untagged when every query finished (#7792)')
        : fail(`query scope: ${JSON.stringify(jobs.queryScope)} tag=${jobs.eightfoldTruncated}`);
    }

    // A query's short-page stop reads the source's own page, not the count left
    // after dedupe: a second query whose first page the first query already
    // returned still walks its deeper pages.
    {
      const { ctx, calls } = recording((c) => {
        const q = params(c).get('query');
        const start = startOf(c);
        if (q === 'a') return { positions: start === 0 ? rows(ids(1, 10)) : [], count: 10 };
        return { positions: start === 0 ? rows(ids(1, 10)) : rows([50]), count: 11 };
      });
      const jobs = await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx);
      calls.filter((c) => params(c).get('query') === 'b').length === 2 && jobs.some((j) => j.externalId === '50')
        ? pass('eightfold keeps walking a query whose first page another query already returned (#7792)')
        : fail(`overlap walk: ${calls.map((c) => `${params(c).get('query')}@${startOf(c)}`).join(' ')}`);
    }

    // A 429 partway through a query: the postings read so far are kept, the
    // board is tagged partial (so scan.mjs logs it partial, not reachable), the
    // warning names the query, and the remaining queries are skipped, since
    // each would spend a full retry cycle on a host that is throttling.
    {
      const { ctx, calls } = recording((c) => {
        const q = params(c).get('query');
        const start = startOf(c);
        if (q === 'first' && start === 10) throw httpErr(429, 'slow down');
        if (q === 'first') return { positions: rows(ids(1, 10)), count: 40 };
        return { positions: rows([200]), count: 1 };
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['first', 'second'] } }, ctx));
      jobs.length === 10 && jobs.eightfoldTruncated === true && boardTruncation(jobs) !== null
        ? pass('eightfold keeps the pages read before a mid-query 429 and tags the board partial (#7792)')
        : fail(`mid-query 429: ${jobs.length} jobs, tag=${jobs.eightfoldTruncated}, truncation=${JSON.stringify(boardTruncation(jobs))}`);
      !calls.some((c) => params(c).get('query') === 'second')
        && JSON.stringify(jobs.queryScope?.queries) === JSON.stringify(['first'])
        ? pass('eightfold skips the remaining queries after a 429, and its queryScope names only the queries started (#7792)')
        : fail(`after 429: scope=${JSON.stringify(jobs.queryScope)} queries=${calls.map((c) => params(c).get('query')).join(',')}`);
      errors.length === 2 && /"first" stopped early on HTTP 429 \(10 of 40 jobs\)/.test(errors[0])
        && /skipped 1 remaining query after HTTP 429 \("second"\)/.test(errors[1])
        ? pass('eightfold names the query a 429 cut short, and the queries it skipped, in its warnings (#7792)')
        : fail(`429 warning: ${JSON.stringify(errors)}`);
    }

    // The same on the PCSX API, which is the one large tenants rate-limit.
    {
      const { ctx, calls } = recording((c) => {
        if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
        const q = params(c).get('query');
        if (q === 'first' && startOf(c) === 10) throw httpErr(429, 'slow down');
        return pcsxPage(q === 'first' ? rows(ids(1, 10)) : rows([200]), q === 'first' ? 40 : 1);
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['first', 'second'] } }, ctx));
      jobs.length === 10 && jobs.eightfoldTruncated === true
        && !calls.some((c) => params(c).get('query') === 'second')
        && calls.filter((c) => c.url.includes('/api/apply/v2/jobs')).length === 1
        && errors.length === 2 && /"first" stopped early on HTTP 429/.test(errors[0])
        ? pass('eightfold handles a mid-query 429 on PCSX the same way: rows kept, board tagged, remaining queries skipped (#7792)')
        : fail(`pcsx mid-query 429: ${jobs.length} jobs, tag=${jobs.eightfoldTruncated}, calls=${calls.map((c) => `${c.url.includes('pcsx') ? 'pcsx' : 'v2'}:${params(c).get('query')}@${startOf(c)}`).join(' ')}, errors=${JSON.stringify(errors)}`);
    }

    // A 429 on the very first request has read nothing: rethrown, as for the
    // full walk, rather than an empty board that looks complete.
    {
      const { ctx } = recording(() => { throw httpErr(429, 'slow down'); });
      let caught = null;
      try { await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx); } catch (e) { caught = e; }
      caught?.status === 429
        ? pass('eightfold rethrows a 429 on the first query\'s first page (#7792)')
        : fail(`first-request 429 with queries: ${caught && caught.message}`);
    }

    // A later query's first page answering 429 keeps the earlier queries'
    // postings and tags the board partial, instead of throwing them away.
    {
      const { ctx, calls } = recording((c) => {
        const q = params(c).get('query');
        if (q === 'second') throw httpErr(429, 'slow down');
        return q === 'first' ? { positions: rows(ids(1, 5)), count: 5 } : { positions: rows([300]), count: 1 };
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['first', 'second', 'third'] } }, ctx));
      jobs.length === 5 && jobs.eightfoldTruncated === true
        && JSON.stringify(jobs.queryScope?.queries) === JSON.stringify(['first', 'second'])
        && !calls.some((c) => params(c).get('query') === 'third')
        && errors.length === 2 && /"second" stopped early on HTTP 429 \(0 jobs\)/.test(errors[0])
        ? pass('eightfold keeps earlier queries\' postings when a later query\'s first page answers 429 (#7792)')
        : fail(`later-query first-page 429: ${jobs.length} jobs, tag=${jobs.eightfoldTruncated}, queries=${calls.map((c) => params(c).get('query')).join(',')}, errors=${JSON.stringify(errors)}`);
    }

    // A query that matched nothing still read a page, so a 429 on the next
    // query is a partial board, not an outage: the guard counts pages read,
    // not postings.
    {
      const { ctx } = recording((c) => {
        if (params(c).get('query') === 'second') throw httpErr(429, 'slow down');
        return { positions: [], count: 0 };
      });
      let caught = null;
      let jobs = null;
      try {
        ({ result: jobs } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['first', 'second'] } }, ctx)));
      } catch (e) { caught = e; }
      caught === null && jobs?.length === 0 && jobs.eightfoldTruncated === true
        ? pass('eightfold reads a 429 after a query that matched nothing as a partial board, not a thrown error (#7792)')
        : fail(`429 after an empty query: caught=${caught && caught.message}, jobs=${jobs?.length}, tag=${jobs?.eightfoldTruncated}`);
    }

    // Any other failure in one query (a 5xx after retries, a network error)
    // keeps what the other queries read and moves on, as google.mjs does.
    {
      const { ctx, calls } = recording((c) => {
        const q = params(c).get('query');
        if (q === 'second') throw httpErr(503, 'unavailable');
        return q === 'first' ? { positions: rows(ids(1, 5)), count: 5 } : { positions: rows([300]), count: 1 };
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['first', 'second', 'third'] } }, ctx));
      jobs.length === 6 && jobs.eightfoldTruncated === true
        && calls.some((c) => params(c).get('query') === 'third')
        && JSON.stringify(jobs.queryScope?.queries) === JSON.stringify(['first', 'second', 'third'])
        && errors.length === 1 && /"second" failed after 0 jobs \(HTTP 503\)/.test(errors[0])
        ? pass('eightfold keeps the other queries\' postings when one query fails with a 5xx, and runs the rest (#7792)')
        : fail(`5xx in one query: ${jobs.length} jobs, tag=${jobs.eightfoldTruncated}, queries=${calls.map((c) => params(c).get('query')).join(',')}, errors=${JSON.stringify(errors)}`);
    }

    // Every query failing on its first page is an outage: thrown, so the board
    // reads as an error and not as an empty board.
    {
      const { ctx } = recording(() => { throw httpErr(503, 'unavailable'); });
      let caught = null;
      try { await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx)); } catch (e) { caught = e; }
      caught?.status === 503
        ? pass('eightfold rethrows when every query fails on its first page (#7792)')
        : fail(`all queries failed: ${caught && caught.message}`);
    }

    // A probe rethrows a query's failure unwrapped: the same error object, since
    // verify-portals recognizes its page-budget error with instanceof.
    {
      const probeError = httpErr(404, 'gone');
      const { ctx } = recording(() => { throw probeError; });
      let caught = null;
      try { await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, { ...ctx, maxPages: 1 }); } catch (e) { caught = e; }
      caught === probeError
        ? pass('eightfold\'s probe rethrows a failed query unwrapped, as the same error object (#7792)')
        : fail(`probe failure: ${caught && caught.message}`);
    }

    // Pacing: a query whose retries ran out before it read a page still made
    // requests, so the next query's first request waits like any other.
    {
      const sleeps = [];
      const { ctx, calls } = recording((c) => {
        if (params(c).get('query') === 'a') throw httpErr(503, 'unavailable');
        return { positions: rows([1]), count: 1 };
      });
      ctx.sleep = async (ms) => { sleeps.push({ ms, before: calls.length }); };
      await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx));
      const firstB = calls.findIndex((c) => params(c).get('query') === 'b');
      firstB > 0 && sleeps.some((s) => s.before === firstB)
        ? pass('eightfold paces the next query\'s first request after a query that failed before reading a page (#7792)')
        : fail(`pacing after a failed query: firstB=${firstB} sleeps=${JSON.stringify(sleeps)}`);
    }

    // A query whose v2 request answers 403 and whose PCSX fallback also fails
    // is that query's failure: the next query still runs.
    {
      let vTried = 0;
      const { ctx, calls } = recording((c) => {
        const q = params(c).get('query');
        if (q === 'a') {
          vTried += 1;
          if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Forbidden');
          throw httpErr(503, 'pcsx down');
        }
        return { positions: rows([7]), count: 1 };
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx));
      vTried > 0 && jobs.length === 1 && jobs.truncated?.reason === 'fetch-error'
        && calls.some((c) => params(c).get('query') === 'b') && /"a" failed after 0 jobs/.test(errors[0] ?? '')
        ? pass('eightfold treats a failed PCSX fallback as that query\'s failure, and runs the next query (#7792)')
        : fail(`pcsx fallback failure: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, errors=${JSON.stringify(errors)}`);
    }

    // A malformed PCSX page partway through a query keeps what was read and
    // moves on, instead of discarding the board.
    {
      const { ctx, calls } = recording((c) => {
        if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
        const q = params(c).get('query');
        if (q === 'a' && startOf(c) === 10) return { unexpected: true };
        return pcsxPage(q === 'a' ? rows(ids(1, 10)) : rows([200]), q === 'a' ? 30 : 1);
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx));
      jobs.length === 11 && jobs.truncated?.reason === 'malformed-page'
        && calls.some((c) => params(c).get('query') === 'b')
        && /"a" failed after 10 jobs \(.*unrecognized \/api\/pcsx\/search body/.test(errors[0] ?? '')
        ? pass('eightfold treats a malformed PCSX page as that query\'s failure, keeping its earlier rows (#7792)')
        : fail(`malformed pcsx page: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, errors=${JSON.stringify(errors)}`);
    }

    // A 2xx query page with no positions list is a failed page, not an empty
    // one: the board is marked partial instead of reading as complete. An
    // empty list is still a real end of results.
    {
      const { ctx } = recording((c) => {
        const q = params(c).get('query');
        if (q === 'a') return { error: 'unavailable' };
        if (q === 'b') return { positions: null, count: 3 };
        return { positions: rows([9]), count: 1 };
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b', 'c'] } }, ctx));
      const empty = recording(() => ({ positions: [], count: 0 }));
      const { result: none } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a'] } }, empty.ctx));
      jobs.length === 1 && jobs.truncated?.reason === 'malformed-page' && errors.filter((e) => /no positions list/.test(e)).length === 2
        && none.length === 0 && none.truncated === undefined
        ? pass('eightfold treats a query page with no positions list as a failed page, and an empty list as the end (#7792)')
        : fail(`no positions list: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, errors=${JSON.stringify(errors)}, empty=${none.length}/${JSON.stringify(none.truncated)}`);
    }

    // A probe of a query walk with a budget above one page rethrows a 429
    // after a page, unwrapped, instead of returning a partial board.
    {
      const limit = httpErr(429, 'slow down');
      const { ctx } = recording((c) => {
        if (startOf(c) === 10) throw limit;
        return { positions: rows(ids(1, 10)), count: 40 };
      });
      let caught = null;
      try { await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, { ...ctx, maxPages: 3 }); } catch (e) { caught = e; }
      caught === limit
        ? pass('eightfold\'s probe of a query walk rethrows a 429 after a page, as the same error object (#7792)')
        : fail(`probe 429 after a page: ${caught ? caught.message : 'returned instead of throwing'}`);
    }

    // The partial board says why, in the canonical shape: a rate limit (scan
    // again later) and an entry max_pages sample are told apart.
    {
      const limited = recording((c) => {
        if (params(c).get('query') === 'a' && startOf(c) === 10) throw httpErr(429, 'slow down');
        return { positions: rows(ids(1, 10)), count: 40 };
      });
      const { result: rl } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { queries: ['a'] } }, limited.ctx));
      const capped = recording((c) => ({ positions: rows(ids(1 + startOf(c), 10)), count: 100 }));
      const { result: pc } = await quiet(() => ef.fetch({ ...TENANT, max_pages: 2, eightfold: { queries: ['a'] } }, capped.ctx));
      const full = recording((c) => ({ positions: rows(ids(1 + startOf(c), 10)), count: 100 }));
      const { result: fw } = await quiet(() => ef.fetch({ ...TENANT, max_pages: 2 }, full.ctx));
      rl.truncated?.reason === 'rate-limited' && rl.truncated.fetched === 10 && rl.eightfoldTruncated === true
        && pc.truncated?.reason === 'entry-limit' && pc.truncated.fetched === 20
        && fw.truncated?.reason === 'entry-limit' && fw.truncated.total === 100
        && boardTruncation(rl)?.reason === 'rate-limited'
        ? pass('eightfold marks a partial board with markTruncated\'s reason and counts, keeping the legacy tag (#7792)')
        : fail(`truncated reason: rl=${JSON.stringify(rl.truncated)} pc=${JSON.stringify(pc.truncated)} fw=${JSON.stringify(fw.truncated)}`);
    }

    // A posting with no id is deduped by its URL.
    {
      const noId = (n) => ({ name: `No-id role ${n}`, canonicalPositionUrl: `https://microsoft.eightfold.ai/careers/job/noid-${n}`, locations: ['Redmond, WA'] });
      const { ctx } = recording((c) => ({ positions: params(c).get('query') === 'a' ? [noId(1), noId(2)] : [noId(2), noId(3)], count: 2 }));
      const jobs = await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, ctx);
      jobs.length === 3 && new Set(jobs.map((j) => j.url)).size === 3
        ? pass('eightfold dedupes a posting with no id by its URL across queries (#7792)')
        : fail(`url-key dedupe: ${jobs.map((j) => j.url).join(' ')}`);
    }

    // max_pages is per query, and a query it samples tags the board.
    {
      const { ctx, calls } = recording((c) => {
        const q = params(c).get('query');
        const start = startOf(c);
        return q === 'big'
          ? { positions: rows(ids(1000 + start, 10)), count: 100 }
          : { positions: rows([1]), count: 1 };
      });
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, max_pages: 2, eightfold: { queries: ['small', 'big'] } }, ctx));
      calls.filter((c) => params(c).get('query') === 'big').length === 2 && jobs.length === 21
        && jobs.eightfoldTruncated === true && errors.length === 1 && /Microsoft partly read \(entry-limit, 21 read\)/.test(errors[0]) && jobs.truncated?.total === undefined
        ? pass('eightfold applies max_pages per query and tags/warns for the query it cut (#7792)')
        : fail(`per-query cap: ${calls.length} calls, ${jobs.length} jobs, tag=${jobs.eightfoldTruncated}, errors=${JSON.stringify(errors)}`);
    }

    // A verify-portals probe (ctx.maxPages) runs the first query only.
    {
      const { ctx, calls } = recording(() => ({ positions: rows(ids(1, 10)), count: 50 }));
      const jobs = await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'] } }, { ...ctx, maxPages: 1 });
      calls.length === 1 && params(calls[0]).get('query') === 'a'
        && JSON.stringify(jobs.queryScope?.queries) === '["a"]' && jobs.eightfoldTruncated === undefined
        ? pass('eightfold probes only the first query, for one page (#7792)')
        : fail(`probe with queries: ${calls.map((c) => c.url).join(' ')} scope=${JSON.stringify(jobs.queryScope)}`);
    }

    // A PCSX tenant gets the same search parameters on /api/pcsx/search, and the
    // API switch happens once for the whole run, not once per query.
    {
      const { ctx, calls } = recording((c) => {
        if (c.url.includes('/api/apply/v2/jobs')) throw httpErr(403, 'Not authorized for PCSX');
        return pcsxPage(rows([params(c).get('query') === 'a' ? 1 : 2]), 1);
      });
      const jobs = await ef.fetch({ ...TENANT, eightfold: { queries: ['a', 'b'], location: 'United States' } }, ctx);
      const pcsx = calls.filter((c) => c.url.includes('/api/pcsx/search'));
      const v2 = calls.filter((c) => c.url.includes('/api/apply/v2/jobs'));
      jobs.length === 2 && v2.length === 1 && pcsx.length === 2
        && pcsx.map((c) => params(c).get('query')).join(',') === 'a,b'
        && pcsx.every((c) => params(c).get('location') === 'United States')
        ? pass('eightfold forwards query/location to PCSX and switches APIs once per run (#7792)')
        : fail(`pcsx queries: ${calls.map((c) => c.url).join(' ')}`);
    }

    // Search terms come from portals.yml: URLSearchParams encodes them, so a
    // term cannot add or override a parameter.
    {
      const url = buildPcsxUrl({ host: 'acme.eightfold.ai', domain: null }, 0, { query: 'a&start=999#x', location: 'São Paulo' });
      const p = new URL(url).searchParams;
      p.get('query') === 'a&start=999#x' && p.getAll('start').join() === '0' && p.get('location') === 'São Paulo' && hostOf(url) === 'acme.eightfold.ai'
        ? pass('eightfold encodes search terms with URLSearchParams (no parameter injection) (#7792)')
        : fail(`encoded search url: ${url}`);
    }

    // resolveSearch: trims, drops blanks and repeats; an empty list is the full
    // walk; a malformed block throws before any request is made.
    {
      const s = resolveSearch({ eightfold: { queries: [' Data Engineer ', '', 'data engineer', 'b'], location: ' United States ' } });
      JSON.stringify(s) === JSON.stringify({ queries: ['Data Engineer', 'b'], location: 'United States' })
        && JSON.stringify(resolveSearch({})) === JSON.stringify({ queries: [], location: null })
        && resolveSearch({ eightfold: { queries: [] } }).queries.length === 0
        ? pass('resolveSearch() trims, drops blank and repeated queries (case-insensitively, first spelling kept), and reads no block as the full walk (#7792)')
        : fail(`resolveSearch: ${JSON.stringify(s)}`);

      const bad = [
        { eightfold: 'data engineer' },
        { eightfold: { queries: 'data engineer' } },
        { eightfold: { queries: ['ok', 42] } },
        { eightfold: { queries: ['ok'], location: ['United States'] } },
        { eightfold: { query: ['data engineer'] } },
        { eightfold: { queries: ['  ', ''] } },
        // An explicit null (a YAML key left blank) is not an omitted key: it
        // must not start the full walk the block is there to avoid.
        { eightfold: { queries: null } },
        { eightfold: { queries: ['ok'], location: null } },
      ];
      let touched = false;
      const throwing = [];
      for (const extra of bad) {
        try {
          await ef.fetch({ ...TENANT, ...extra }, { transport: 'http', sleep: async () => {}, fetchJson: async () => { touched = true; return {}; } });
        } catch (e) {
          if (/eightfold\.(queries|location)|eightfold: block/.test(e.message)) throwing.push(extra);
        }
      }
      throwing.length === bad.length && !touched
        ? pass(`eightfold rejects ${bad.length} malformed eightfold blocks before any request (#7792)`)
        : fail(`malformed config: ${throwing.length}/${bad.length} threw, fetchJson called=${touched}`);
    }

    // location without queries narrows nothing: the full board is read, and the
    // entry is told why its location had no effect.
    {
      const { ctx, calls } = recording(() => ({ positions: rows([1]), count: 1 }));
      const { result: jobs, errors } = await quiet(() => ef.fetch({ ...TENANT, eightfold: { location: 'United States' } }, ctx));
      !params(calls[0]).has('location') && jobs.queryScope === undefined && errors.some((e) => /eightfold\.location.*eightfold\.queries/.test(e))
        ? pass('eightfold warns that eightfold.location applies only with eightfold.queries, and walks the full board (#7792)')
        : fail(`location only: ${calls[0]?.url} errors=${JSON.stringify(errors)}`);
    }
  }

} catch (e) {
  fail(`eightfold provider tests crashed: ${e.message}`);
}
