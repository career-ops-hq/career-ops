// tests/providers/kalibrr.test.mjs — Kalibrr (Indonesia-heavy SEA board).
//
// The endpoint is public and unauthenticated, so this file is entirely offline:
// the payloads are the shapes observed live on 2026-09-23 (1,279 live postings,
// `company` an object, `google_location.address_components` carrying the city).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — kalibrr');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/kalibrr.mjs')).href);
  const kalibrr = mod.default;
  const { normalizeKalibrrJob } = mod;

  if (kalibrr.id === 'kalibrr') pass('kalibrr.id is "kalibrr"');
  else fail(`kalibrr.id is ${JSON.stringify(kalibrr.id)}`);

  if (kalibrr.detect({ name: 'X', careers_url: 'https://www.kalibrr.com/job-board/te' }) === null) {
    pass('kalibrr.detect() returns null — explicit provider only, no URL auto-detection');
  } else {
    fail('kalibrr.detect() should return null for any URL');
  }

  // A live row shape, trimmed to the fields the parser reads.
  const liveRow = {
    id: 272829,
    name: 'Investor Relations Intern',
    slug: 'investor-relations-intern',
    company: { code: 'agung-sedayu-group', name: 'Agung Sedayu Group' },
    company_name: 'Agung Sedayu Group',
    google_location: {
      address_components: { city: 'North Jakarta', region: 'DKI Jakarta', country: 'Indonesia' },
    },
    activation_date: '2026-09-23T11:55:37.266927+00:00',
    created_at: '2026-09-23T11:55:34.217691+00:00',
    description: '<ul><li>Support the preparation of <strong>Investor Relations</strong> materials.</li></ul>',
    qualifications: '<p>Fresh graduates welcome</p>',
    is_work_from_home: false,
    salary_interval: 'month',
    base_salary: 2300000,
  };

  const parsed = normalizeKalibrrJob(liveRow, 'Kalibrr');
  if (
    parsed
    && parsed.title === 'Investor Relations Intern'
    && parsed.url === 'https://www.kalibrr.com/c/agung-sedayu-group/jobs/272829/investor-relations-intern'
  ) {
    pass('normalizeKalibrrJob builds the canonical /c/{company code}/jobs/{id}/{slug} URL');
  } else {
    fail(`normalizeKalibrrJob returned ${JSON.stringify(parsed)}`);
  }

  if (parsed?.company === 'Agung Sedayu Group') pass('normalizeKalibrrJob reads company.name (an object, not a JSON string)');
  else fail(`normalizeKalibrrJob company = ${JSON.stringify(parsed?.company)}`);

  if (parsed?.location === 'North Jakarta, DKI Jakarta, Indonesia') {
    pass('normalizeKalibrrJob joins city/region/country from google_location');
  } else {
    fail(`normalizeKalibrrJob location = ${JSON.stringify(parsed?.location)}`);
  }

  if (parsed?.postedAt === Date.parse('2026-09-23T11:55:37.266927+00:00')) {
    pass('normalizeKalibrrJob prefers activation_date for postedAt');
  } else {
    fail(`normalizeKalibrrJob postedAt = ${JSON.stringify(parsed?.postedAt)}`);
  }

  if (parsed?.description === 'Support the preparation of Investor Relations materials. Fresh graduates welcome') {
    pass('normalizeKalibrrJob flattens description + qualifications HTML to plain text');
  } else {
    fail(`normalizeKalibrrJob description = ${JSON.stringify(parsed?.description)}`);
  }

  if (parsed?.salary === undefined) {
    pass('normalizeKalibrrJob never attaches salary — the board publishes a monthly figure, the Job contract is annual');
  } else {
    fail(`normalizeKalibrrJob attached salary ${JSON.stringify(parsed?.salary)} (must stay unset)`);
  }

  // created_at is the fallback before activation.
  const createdOnly = normalizeKalibrrJob(
    { id: 1, name: 'Role', slug: 'role', created_at: '2026-01-02T03:04:05+00:00' },
    'Kalibrr',
  );
  if (createdOnly?.postedAt === Date.parse('2026-01-02T03:04:05+00:00')) {
    pass('normalizeKalibrrJob falls back to created_at when activation_date is absent');
  } else {
    fail(`normalizeKalibrrJob created_at fallback = ${JSON.stringify(createdOnly?.postedAt)}`);
  }

  // The company-code segment is cosmetic: a row without one still resolves.
  const noCode = normalizeKalibrrJob({ id: 7, name: 'Role', slug: 'role' }, 'PortalName');
  if (noCode?.url === 'https://www.kalibrr.com/c/-/jobs/7/role') {
    pass('normalizeKalibrrJob falls back to the cosmetic "-" company segment when code is missing');
  } else {
    fail(`normalizeKalibrrJob no-code URL = ${JSON.stringify(noCode?.url)}`);
  }

  if (noCode?.company === 'PortalName') pass('normalizeKalibrrJob falls back to the portal entry name for company');
  else fail(`normalizeKalibrrJob fallback company = ${JSON.stringify(noCode?.company)}`);

  // Remote flag becomes a location token, as other providers do.
  const remote = normalizeKalibrrJob({ id: 9, name: 'Role', slug: 'r', is_work_from_home: true }, 'X');
  if (remote?.location === 'Remote') pass('normalizeKalibrrJob appends "Remote" when is_work_from_home is set');
  else fail(`normalizeKalibrrJob remote location = ${JSON.stringify(remote?.location)}`);

  // Drop rules.
  if (normalizeKalibrrJob({ id: 1, slug: 'x' }, 'X') === null) pass('normalizeKalibrrJob returns null for title-less rows');
  else fail('normalizeKalibrrJob should return null for a row without a title');
  if (normalizeKalibrrJob({ name: 'Role', slug: 'x' }, 'X') === null) pass('normalizeKalibrrJob returns null for id-less rows (no URL to dedup on)');
  else fail('normalizeKalibrrJob should return null for a row without an id');
  if (normalizeKalibrrJob(null, 'X') === null && normalizeKalibrrJob(42, 'X') === null) {
    pass('normalizeKalibrrJob handles null/number input safely');
  } else {
    fail('normalizeKalibrrJob should return null for null/non-object input');
  }

  // ── fetch() ────────────────────────────────────────────────────────────
  const onePage = {
    count: 2,
    jobs: [
      { id: 1, name: 'Data Engineer', slug: 'data-engineer', company: { code: 'acme', name: 'Acme' } },
      { id: 2, name: 'Analyst', slug: 'analyst', company: { code: 'acme', name: 'Acme' } },
    ],
  };
  let capturedUrl = null;
  let capturedOpts = null;
  const fetched = await kalibrr.fetch(
    { name: 'Kalibrr ID', provider: 'kalibrr', pageSize: 100 },
    { fetchJson: async (url, opts) => { capturedUrl = url; capturedOpts = opts; return onePage; } },
  );

  if (capturedUrl === 'https://www.kalibrr.com/kjs/job_board/search?limit=100&offset=0') {
    pass('kalibrr.fetch() requests the job-board search with limit/offset');
  } else {
    fail(`kalibrr.fetch() requested ${JSON.stringify(capturedUrl)}`);
  }

  if (capturedOpts?.redirect === 'error') pass('kalibrr.fetch() passes redirect:"error" to fetchJson (SSRF guard)');
  else fail(`kalibrr.fetch() should pass redirect:"error", got: ${JSON.stringify(capturedOpts)}`);

  if (fetched.length === 2) pass('kalibrr.fetch() returns both rows and stops at count');
  else fail(`kalibrr.fetch() returned ${fetched.length} jobs (expected 2)`);

  // A row whose id is an object is no id: it is not coerced (String() would
  // throw or collapse to "[object Object]"), and its page still counts as progress.
  {
    let calls = 0;
    const row = (id) => ({ id, name: `Role ${id}`, slug: `r-${id}`, company: { code: 'acme', name: 'Acme' } });
    const objIdJobs = await kalibrr.fetch(
      { name: 'Obj', provider: 'kalibrr', pageSize: 2 },
      { sleep: async () => {}, fetchJson: async (url) => {
        calls++;
        const offset = Number(new URL(url).searchParams.get('offset'));
        if (offset === 0) return { count: 5, jobs: [row(1), { id: { toString: null }, name: 'Broken' }] };
        if (offset === 2) return { count: 5, jobs: [{ id: { toString: null }, name: 'Broken 2', x: 1 }, { id: { v: 2 }, name: 'Broken 3' }] };
        return { count: 5, jobs: [row(5)] };
      } },
    );
    if (calls === 3 && objIdJobs.length === 2 && !objIdJobs.truncated) pass('kalibrr.fetch() does not coerce object ids and keeps walking past a page of them');
    else fail(`kalibrr.fetch() object ids: ${calls} calls, ${objIdJobs.length} jobs, truncated=${JSON.stringify(objIdJobs.truncated)}`);
  }

  // searchKeywords maps to the API's own `text` param.
  let kwUrl = null;
  await kalibrr.fetch(
    { name: 'Kalibrr', provider: 'kalibrr', searchKeywords: 'engineer' },
    { fetchJson: async (url) => { kwUrl = url; return { count: 0, jobs: [] }; } },
  );
  if (kwUrl === 'https://www.kalibrr.com/kjs/job_board/search?limit=100&offset=0&text=engineer') {
    pass('kalibrr.fetch() maps searchKeywords onto the API\'s `text` filter');
  } else {
    fail(`kalibrr.fetch() keyword URL = ${JSON.stringify(kwUrl)}`);
  }

  // Pagination: count (not the page size) drives the stop.
  const pages = [];
  const paged = await kalibrr.fetch(
    { name: 'Kalibrr', provider: 'kalibrr', pageSize: 2 },
    {
      fetchJson: async (url) => {
        pages.push(new URL(url).searchParams.get('offset'));
        return { count: 3, jobs: [1, 2].slice(0, 3 - Number(pages[pages.length - 1])).map((i) => ({ id: Number(pages[pages.length - 1]) + i, name: `Role ${i}`, slug: `r${i}`, company: { code: 'c', name: 'C' } })) };
      },
    },
  );
  if (pages.join(',') === '0,2' && paged.length === 3) {
    pass('kalibrr.fetch() walks pages until the short last page');
  } else {
    fail(`kalibrr.fetch() pagination = offsets [${pages.join(',')}] rows ${paged.length} (expected offsets 0,2 and 3 rows)`);
  }

  // An empty board is an empty result, not an error.
  const emptyBoard = await kalibrr.fetch(
    { name: 'Kalibrr', provider: 'kalibrr' },
    { fetchJson: async () => ({ count: 0, jobs: [] }) },
  );
  if (Array.isArray(emptyBoard) && emptyBoard.length === 0) pass('kalibrr.fetch() returns [] for an empty board');
  else fail(`kalibrr.fetch() empty board = ${JSON.stringify(emptyBoard)}`);

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // the old code stopped silently at 20 pages (max_pages clamped to 200).
  // ctx.sleep is injected so the suite never wall-clock waits.
  const realWarn = console.warn;
  const realError = console.error;
  const TOTAL = 60000; // 600 pages of 100: 3x the old 200-page ceiling
  const bigBoard = (calls, sleeps = []) => ({
    fetchJson: async (url) => {
      calls.n += 1;
      const offset = Number(new URL(url).searchParams.get('offset'));
      const limit = Number(new URL(url).searchParams.get('limit'));
      const n = Math.max(0, Math.min(limit, TOTAL - offset));
      return {
        count: TOTAL,
        jobs: Array.from({ length: n }, (_, i) => ({ id: offset + i, name: `Role ${offset + i}`, slug: `r-${offset + i}`, company: { code: 'c', name: 'C' } })),
      };
    },
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const bigErrors = [];
  console.error = (...a) => bigErrors.push(a.join(' '));
  console.warn = (...a) => bigErrors.push(a.join(' '));
  try {
    const calls = { n: 0 };
    const sleeps = [];
    const big = await kalibrr.fetch({ name: 'Kalibrr', provider: 'kalibrr' }, bigBoard(calls, sleeps));
    // 600 full pages, then one empty request past an exact-multiple total.
    if (big.length === TOTAL && new Set(big.map((j) => j.url)).size === TOTAL && calls.n === 601 && !boardTruncation(big) && bigErrors.length === 0) {
      pass('kalibrr.fetch() reads a 60,000-match board whole (3x the old 200-page ceiling), no warning');
    } else {
      fail(`kalibrr.fetch() big board = ${big.length} job(s), ${calls.n} call(s), warnings ${JSON.stringify(bigErrors)}`);
    }
    if (sleeps.length === calls.n - 1 && sleeps.every((ms) => ms > 0)) pass('kalibrr.fetch() paces via ctx.sleep between pages only');
    else fail(`kalibrr.fetch() ctx.sleep calls = ${sleeps.length} for ${calls.n} pages`);

    bigErrors.length = 0;
    const sampleCalls = { n: 0 };
    const sampled = await kalibrr.fetch({ name: 'Kalibrr', provider: 'kalibrr', max_pages: 2 }, bigBoard(sampleCalls));
    const t = boardTruncation(sampled);
    if (sampleCalls.n === 2 && sampled.length === 200 && t?.reason === 'entry-limit' && t.total === TOTAL && bigErrors.length === 1 && /partly read \(entry-limit/.test(bigErrors[0])) {
      pass('kalibrr.fetch() treats entry max_pages as a reported partial read (entry-limit, with the board total)');
    } else {
      fail(`kalibrr.fetch() entry max_pages = ${sampleCalls.n} call(s), t=${JSON.stringify(t)}, warnings ${JSON.stringify(bigErrors)}`);
    }
  } finally {
    console.warn = realWarn;
    console.error = realError;
  }

  // A probe asks whether the board is live, not what it contains. The mock
  // returns a FULL page (pageSize defaults to 100) so the short-page stop cannot
  // end the walk on its own: only the ctx.maxPages cap can, which is the whole
  // point of the assertion. With a one-row page this test would pass even if the
  // provider ignored ctx.maxPages entirely.
  let probeCalls = 0;
  const probeWarnings = [];
  console.warn = (msg) => probeWarnings.push(String(msg));
  let probe;
  try {
    probe = await kalibrr.fetch(
      { name: 'Kalibrr', provider: 'kalibrr', max_pages: 20 },
      {
        fetchJson: async () => {
          probeCalls += 1;
          return {
            count: 999999,
            jobs: Array.from({ length: 100 }, (_, i) => ({
              id: `p${probeCalls}-${i}`,
              name: `Role ${i}`,
              slug: `s-${probeCalls}-${i}`,
              company: { code: 'c', name: 'C' },
            })),
          };
        },
        sleep: async () => {},
        maxPages: 1,
      },
    );
  } finally {
    console.warn = realWarn;
  }
  if (probeCalls === 1 && probe.length === 100) {
    pass('kalibrr.fetch() honors ctx.maxPages (health probe reads exactly one full page)');
  } else {
    fail(`kalibrr.fetch() probe = ${probeCalls} request(s), ${probe.length} job(s) (expected 1 request, 100 jobs)`);
  }
  if (probeWarnings.length === 0) {
    pass('kalibrr.fetch() does not advise raising max_pages for a ctx.maxPages cap');
  } else {
    fail(`kalibrr.fetch() warned during a probe: ${JSON.stringify(probeWarnings)}`);
  }
  if (probe.truncated === undefined) pass('kalibrr.fetch() does not mark a ctx.maxPages cap truncated');
  else fail(`kalibrr.fetch() marked a probe truncated: ${JSON.stringify(probe.truncated)}`);

  // ── Contentless bodies are an empty board, not a broken one ───────────
  for (const emptyBody of [null, {}, [], { jobs: null }, { jobs: [] }]) {
    let threwOnEmpty = false;
    let emptyResult = null;
    try {
      emptyResult = await kalibrr.fetch(
        { name: 'Kalibrr', provider: 'kalibrr' },
        { fetchJson: async () => emptyBody, sleep: async () => {} },
      );
    } catch {
      threwOnEmpty = true;
    }
    if (!threwOnEmpty && Array.isArray(emptyResult) && emptyResult.length === 0) {
      pass(`kalibrr.fetch() returns [] for a contentless body ${JSON.stringify(emptyBody)}`);
    } else {
      fail(`kalibrr.fetch() contentless body ${JSON.stringify(emptyBody)} threw=${threwOnEmpty}`);
    }
  }

  // ── Exhaustion policy: page 1 fails loud, a later page keeps its pages ──
  let firstPageThrew = false;
  try {
    await kalibrr.fetch(
      { name: 'Kalibrr', provider: 'kalibrr' },
      { fetchJson: async () => { throw new Error('HTTP 500 Server Error'); }, sleep: async () => {} },
    );
  } catch (e) {
    firstPageThrew = /HTTP 500/.test(e.message);
  }
  if (firstPageThrew) pass('kalibrr.fetch() fails loud when the first page cannot be fetched (no silent empty board)');
  else fail('kalibrr.fetch() should rethrow a first-page fetch failure');

  const partialWarnings = [];
  console.warn = (msg) => partialWarnings.push(String(msg));
  let partial;
  try {
    partial = await kalibrr.fetch(
      { name: 'Kalibrr', provider: 'kalibrr', max_pages: 3, pageSize: 2 },
      {
        fetchJson: async (url) => {
          const offset = Number(new URL(url).searchParams.get('offset'));
          if (offset > 0) throw new Error('HTTP 500 Server Error');
          return {
            count: 999,
            jobs: [
              { id: 'a', name: 'A', slug: 'a', company: { code: 'c', name: 'C' } },
              { id: 'b', name: 'B', slug: 'b', company: { code: 'c', name: 'C' } },
            ],
          };
        },
        sleep: async () => {},
      },
    );
  } finally {
    console.warn = realWarn;
  }
  if (partial.length === 2) pass('kalibrr.fetch() keeps the pages already collected when a later page fails');
  else fail(`kalibrr.fetch() partial result = ${partial.length} job(s) (expected 2)`);
  if (!partialWarnings.some((m) => /raise max_pages/.test(m))) {
    pass('kalibrr.fetch() does not blame max_pages for a fetch-error stop');
  } else {
    fail(`kalibrr.fetch() warned about max_pages after a fetch error: ${JSON.stringify(partialWarnings)}`);
  }
  const partialMark = partial.truncated;
  if (partialMark?.reason === 'fetch-error' && partialMark.fetched === 2 && partialMark.total === 999) {
    pass('kalibrr.fetch() marks a later-page fetch error truncated with fetched and total');
  } else {
    fail(`kalibrr.fetch() fetch-error mark = ${JSON.stringify(partialMark)}`);
  }

  // ── Bounded retry: a 429 is retried, then the policy applies ──────────
  let attempts = 0;
  let retriedThenThrew = false;
  try {
    await kalibrr.fetch(
      { name: 'Kalibrr', provider: 'kalibrr' },
      {
        fetchJson: async () => {
          attempts += 1;
          const err = new Error('HTTP 429 Too Many Requests');
          err.status = 429;
          throw err;
        },
        sleep: async () => {},
      },
    );
  } catch (e) {
    retriedThenThrew = /429/.test(e.message);
  }
  if (retriedThenThrew && attempts === 3) {
    pass('kalibrr.fetch() retries a 429 twice (3 attempts) then fails loud on page 1');
  } else {
    fail(`kalibrr.fetch() retry exhaustion = ${attempts} attempt(s), threw=${retriedThenThrew}`);
  }

  // ── A lone surrogate in a host-controlled segment drops only that row ──
  const surrogateRun = await kalibrr.fetch(
    { name: 'Kalibrr', provider: 'kalibrr' },
    {
      fetchJson: async () => ({
        count: 3,
        jobs: [
          { id: 'ok-1', name: 'Good Role', slug: 'good-role', company: { code: 'c', name: 'C' } },
          { id: '\uD800bad', name: 'Bad Id', slug: 'bad', company: { code: 'c', name: 'C' } },
          { id: 'ok-2', name: 'Another', slug: '\uDFFFbad', company: { code: 'c', name: 'C' } },
        ],
      }),
      sleep: async () => {},
    },
  );
  if (surrogateRun.length === 1 && surrogateRun[0].url === 'https://www.kalibrr.com/c/c/jobs/ok-1/good-role') {
    pass('kalibrr.fetch() drops only the rows whose id/slug holds a lone surrogate (no URIError abort)');
  } else {
    fail(`kalibrr.fetch() surrogate run = ${JSON.stringify(surrogateRun.map((j) => j.url))}`);
  }

  // ── Host-controlled segments are percent-encoded ──────────────────────
  const escaped = normalizeKalibrrJob(
    { id: '1/../../about', name: 'Role', slug: 'a?b#c', company: { code: 'c' } },
    'X',
  );
  if (escaped && !escaped.url.includes('/about') && new URL(escaped.url).pathname.startsWith('/c/c/jobs/')) {
    pass('normalizeKalibrrJob percent-encodes path segments so a slash cannot escape its slot');
  } else {
    fail(`normalizeKalibrrJob unencoded segment = ${JSON.stringify(escaped?.url)}`);
  }

  // Malformed payloads fail loudly rather than reporting an empty board.
  let threw = false;
  try {
    await kalibrr.fetch({ name: 'X', provider: 'kalibrr' }, { fetchJson: async () => ({ wrong: true }) });
  } catch (e) {
    threw = /unexpected API response/.test(e.message);
  }
  if (threw) pass('kalibrr.fetch() throws on an unexpected API response shape');
  else fail('kalibrr.fetch() should throw when the jobs array is absent');

  // SSRF allowlist runs before any network call. The cases are chosen to be
  // mutation-sensitive: a fully-disjoint host (`evil.example.com`) is rejected
  // by an exact-equality check AND by a weakened suffix check, so on its own it
  // cannot tell the two apart. `evilwww.kalibrr.com` and `x.www.kalibrr.com`
  // are both accepted by `.endsWith('www.kalibrr.com')` and rejected only by
  // exact equality, and the scheme case keeps the HTTPS-only check load-bearing.
  for (const [label, api] of [
    ['a fully-disjoint host', 'https://evil.example.com/kjs/job_board/search'],
    ['a host that merely ends with the trusted name', 'https://evilwww.kalibrr.com/kjs/job_board/search'],
    ['a subdomain of the trusted name', 'https://x.www.kalibrr.com/kjs/job_board/search'],
    ['the trusted name as a prefix of another host', 'https://www.kalibrr.com.evil.example.com/kjs/job_board/search'],
    ['a plain-HTTP trusted host', 'http://www.kalibrr.com/kjs/job_board/search'],
  ]) {
    let guardThrew = false;
    let fetched = false;
    try {
      await kalibrr.fetch(
        { name: 'X', provider: 'kalibrr', api },
        { fetchJson: async () => { fetched = true; return { count: 0, jobs: [] }; } },
      );
    } catch (e) {
      guardThrew = /untrusted hostname|must use HTTPS/.test(e.message);
    }
    if (guardThrew && !fetched) pass(`kalibrr.fetch() rejects ${label} before fetching`);
    else fail(`kalibrr.fetch() host guard for ${label}: threw=${guardThrew} fetched=${fetched}`);
  }
} catch (e) {
  fail(`kalibrr suite crashed: ${e.message}`);
}
