// tests/providers/neogov.test.mjs — NEOGOV (schooljobs.com / governmentjobs.com) provider.
// Pages the HTML list endpoint 10 at a time under its own ceiling; covers detect()
// host/path gating, the HTML parser (entities, off-site links, empty-vs-wrong-page),
// and the pagination contract.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — neogov');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/neogov.mjs')).href);
  const neogov = mod.default;
  const { parseNeogovPage } = mod;

  if (neogov.id === 'neogov') pass('neogov.id is "neogov"');
  else fail(`neogov.id is ${JSON.stringify(neogov.id)}`);

  // ── detect() ──────────────────────────────────────────────────────
  const detectCases = [
    ['https://www.schooljobs.com/careers/exampleco', 'https://www.schooljobs.com/careers/home/index?agency=exampleco&sort=PostingDate&isDescendingSort=true&page=1'],
    ['https://www.schooljobs.com/careers/exampleco/facultypositions', 'https://www.schooljobs.com/careers/home/index?agency=exampleco&departmentFolder=facultypositions&sort=PostingDate&isDescendingSort=true&page=1'],
    ['https://schooljobs.com/careers/ExampleCo/', 'https://www.schooljobs.com/careers/home/index?agency=exampleco&sort=PostingDate&isDescendingSort=true&page=1'],
    ['https://www.governmentjobs.com/careers/exampleco', 'https://www.governmentjobs.com/careers/home/index?agency=exampleco&sort=PostingDate&isDescendingSort=true&page=1'],
  ];
  for (const [url, expected] of detectCases) {
    const hit = neogov.detect({ name: 'Acme', careers_url: url });
    if (hit && hit.url === expected) pass(`neogov.detect() resolves ${url}`);
    else fail(`neogov.detect(${url}) returned ${JSON.stringify(hit)}`);
  }
  const negatives = {
    'a non-NEOGOV host': { careers_url: 'https://example.com/careers/exampleco' },
    'a path-spoofed URL': { careers_url: 'https://evil.example/www.schooljobs.com/careers/exampleco' },
    'a lookalike host': { careers_url: 'https://www.schooljobs.com.evil.example/careers/exampleco' },
    'http': { careers_url: 'http://www.schooljobs.com/careers/exampleco' },
    'a non-/careers path': { careers_url: 'https://www.schooljobs.com/jobs/exampleco' },
    'no agency': { careers_url: 'https://www.schooljobs.com/careers' },
    "the site's own /careers/home path": { careers_url: 'https://www.schooljobs.com/careers/home/index' },
    'an agency with illegal characters': { careers_url: 'https://www.schooljobs.com/careers/a%20b' },
    'a malformed URL': { careers_url: 'not a url' },
    'null careers_url': { careers_url: null },
    'a non-string careers_url': { careers_url: 7 },
    'no careers_url': {},
  };
  for (const [label, extra] of Object.entries(negatives)) {
    let got;
    try { got = neogov.detect({ name: 'X', ...extra }); } catch (e) { got = `threw ${e.message}`; }
    if (got === null) pass(`neogov.detect() returns null for ${label}`);
    else fail(`neogov.detect() for ${label} returned ${JSON.stringify(got)}`);
  }

  // ── parser ────────────────────────────────────────────────────────
  const ORIGIN = 'https://www.schooljobs.com';
  const item = (id, slug, title, loc, folder = '') => `
    <li class="list-item" data-job-id="${id}">
      <h3 class="job-item-link-container">
        <a aria-label="${title}" class="item-details-link" data-department-name="X" href="/careers/exampleco/${folder}jobs/${id}/${slug}" rel="">${title}</a>
      </h3>
      <ul class="list-meta">
        <li>${loc}</li>
        <li>Part-time Hourly <span>-</span> $93.18 Hourly</li>
      </ul>
    </li>`;
  const listHtml = `<div class="listing-title"></div><ul class="unstyled search-results-listing-container job-listing-container ">`
    + item(11, 'math-professor', 'Part-time Math &amp; Science Professor &#8211; Pool', 'Vancouver, WA', 'faculty/')
    + item(12, 'it-professor', 'IT Professor', 'Ridgefield, WA')
    + `<li class="list-item"><a class="item-details-link" href="https://evil.example/careers/exampleco/jobs/13/x">Off-site</a></li>`
    + `<li class="list-item"><a class="item-details-link" href="/careers/exampleco/about">Not a job path</a></li>`
    + `<li class="list-item"><span>no link at all</span></li>`
    + `</ul>`;
  const jobs = parseNeogovPage(listHtml, 'Acme', ORIGIN);
  if (jobs.length === 2) pass('parseNeogovPage keeps on-site /jobs/<id> links, drops off-site, non-job and link-less items');
  else fail(`parseNeogovPage returned ${jobs.length} jobs (expected 2): ${JSON.stringify(jobs)}`);
  if (jobs[0]?.url === `${ORIGIN}/careers/exampleco/faculty/jobs/11/math-professor` && jobs[0]?.company === 'Acme') pass('parseNeogovPage resolves the relative href against the origin and sets company');
  else fail(`parseNeogovPage url/company was ${JSON.stringify(jobs[0])}`);
  if (jobs[0]?.title === 'Part-time Math & Science Professor – Pool') pass('parseNeogovPage decodes entities in the title before returning it (&amp; and &#8211;)');
  else fail(`parseNeogovPage title was ${JSON.stringify(jobs[0]?.title)}`);
  if (jobs[0]?.location === 'Vancouver, WA' && jobs[1]?.location === 'Ridgefield, WA') pass('parseNeogovPage takes the first <li> of list-meta as the location');
  else fail(`parseNeogovPage locations were ${jobs[0]?.location} / ${jobs[1]?.location}`);

  for (const empty of ['', '  \n', null, undefined]) {
    if (parseNeogovPage(empty, 'X', ORIGIN).length === 0) pass(`parseNeogovPage ${JSON.stringify(empty)} → []`);
    else fail(`parseNeogovPage ${JSON.stringify(empty)} should be []`);
  }
  const notFound = '<div class="jobs-not-found-container"><h2 class="not-found-text">No jobs at this time.</h2></div>';
  if (parseNeogovPage(notFound, 'X', ORIGIN).length === 0) pass('parseNeogovPage "No jobs" page → [] (empty board / past the last page)');
  else fail('parseNeogovPage should treat the not-found page as empty');
  try { parseNeogovPage('<html><body>Please sign in</body></html>', 'X', ORIGIN); fail('parseNeogovPage should throw on a page that is not the job list'); }
  catch (e) { if (/not a NEOGOV job list/.test(e.message)) pass('parseNeogovPage throws a descriptive error on an unrecognised page'); else fail(`parseNeogovPage threw: ${e.message}`); }

  // ── fetch() ───────────────────────────────────────────────────────
  const pageOf = (start, n) => `<ul class="search-results-listing-container">${Array.from({ length: n }, (_, i) => item(start + i, `job-${start + i}`, `Job ${start + i}`, 'Vancouver, WA')).join('')}</ul>`;
  const noSleep = async () => {};
  const entry = { name: 'Acme', careers_url: 'https://www.schooljobs.com/careers/exampleco' };
  const pageNo = (url) => Number(new URL(url).searchParams.get('page'));
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));

  try {
    // 10 + 10 + 3 then stops on the short/empty page
    let calls = [];
    let ctx = {
      fetchText: async (url, opts) => {
        calls.push({ url, opts });
        const p = pageNo(url);
        return p === 1 ? pageOf(0, 10) : p === 2 ? pageOf(10, 10) : p === 3 ? pageOf(20, 3) : notFound;
      },
      sleep: noSleep,
    };
    let out = await neogov.fetch(entry, ctx);
    if (out.length === 23) pass('neogov.fetch() walks pages until one adds nothing and returns every posting');
    else fail(`neogov.fetch() returned ${out.length} jobs (expected 23)`);
    if (calls.every((c) => c.opts?.redirect === 'error' && c.opts?.headers?.['X-Requested-With'] === 'XMLHttpRequest')) pass("neogov.fetch() passes redirect: 'error' (and the XHR header) on every request");
    else fail(`neogov.fetch() request opts: ${JSON.stringify(calls.map((c) => c.opts))}`);
    if (calls.every((c) => new URL(c.url).origin === 'https://www.schooljobs.com')) pass('neogov.fetch() only ever requests the entry\'s own www host');
    else fail(`neogov.fetch() urls: ${calls.map((c) => c.url).join(' ')}`);

    // bad entry is refused BEFORE any request
    calls = [];
    try { await neogov.fetch({ name: 'Evil', careers_url: 'https://evil.example/careers/exampleco' }, ctx); fail('neogov.fetch() should throw for a bad careers_url'); }
    catch (e) { if (calls.length === 0 && /cannot derive agency/.test(e.message)) pass('neogov.fetch() throws on a bad careers_url before any request'); else fail(`neogov.fetch() bad-url: ${calls.length} calls, ${e.message}`); }

    // a site that ignores `page` and repeats page 1 must not loop
    calls = [];
    ctx = { fetchText: async (url) => { calls.push(url); return pageOf(0, 10); }, sleep: noSleep };
    out = await neogov.fetch(entry, ctx);
    if (out.length === 10 && calls.length === 2) pass('neogov.fetch() stops when a page repeats what it already has (no runaway loop)');
    else fail(`neogov.fetch() repeating page: ${calls.length} calls, ${out.length} jobs`);
    if (out.truncated === undefined) pass('neogov.fetch() leaves a board that stopped on a repeated page unmarked');
    else fail(`neogov.fetch() repeating page was marked: ${JSON.stringify(out.truncated)}`);

    // Pagination ends only on proof (providers/_paginate.mjs). The old walk
    // stopped at 30 pages by default (200 at most) and called the rest 'page-cap'.
    const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
    const errors = [];
    const realError = console.error;
    console.error = (...a) => errors.push(a.join(' '));
    try {
      const N = 6_003; // 601 pages: 3x the old MAX_PAGES_CAP (200), 20x the old default (30)
      const bigCtx = () => ({ fetchText: async (url) => { calls.push(url); const from = (pageNo(url) - 1) * 10; return pageOf(from, Math.max(0, Math.min(10, N - from))); }, sleep: noSleep });
      calls = [];
      out = await neogov.fetch(entry, bigCtx());
      if (out.length === N && new Set(out.map((j) => j.url)).size === N && calls.length === 601 && !boardTruncation(out) && errors.length === 0) {
        pass('neogov.fetch() reads a 6,003-posting board (601 pages, 3x the old 200-page clamp) whole, ending on the short last page');
      } else fail(`neogov.fetch() big board: ${out.length} jobs, ${calls.length} calls, t=${JSON.stringify(boardTruncation(out))}, errors=${JSON.stringify(errors)}`);

      calls = [];
      out = await neogov.fetch({ ...entry, max_pages: 2 }, bigCtx());
      const t = boardTruncation(out);
      if (calls.length === 2 && out.length === 20 && t?.reason === 'entry-limit' && errors.length === 1 && /partly read \(entry-limit/.test(errors[0])) {
        pass('neogov.fetch() treats an entry max_pages as a reported partial read (entry-limit)');
      } else fail(`neogov.fetch() entry max_pages: ${calls.length} calls, ${out.length} jobs, t=${JSON.stringify(t)}, errors=${JSON.stringify(errors)}`);
      errors.length = 0;

      // a short page inside the entry limit is the board's end: no mark
      calls = [];
      const shortAtLimit = await neogov.fetch({ ...entry, max_pages: 2 }, { fetchText: async (url) => { calls.push(url); return pageNo(url) === 1 ? pageOf(10, 10) : pageOf(20, 3); }, sleep: noSleep });
      if (calls.length === 2 && shortAtLimit.length === 13 && !boardTruncation(shortAtLimit) && errors.length === 0) pass('neogov.fetch() treats a short page at the entry limit as the end of the board: no mark');
      else fail(`neogov.fetch() short page at the limit: ${calls.length} calls, ${shortAtLimit.length} jobs, t=${JSON.stringify(boardTruncation(shortAtLimit))}`);

      // fullness counts the cards the source sent: one untitled card on a full
      // ten-card page does not make it short, so the walk goes on
      calls = [];
      const withBadCard = (start) => `<ul class="search-results-listing-container">${Array.from({ length: 9 }, (_, i) => item(start + i, `job-${start + i}`, `Job ${start + i}`, 'Vancouver, WA')).join('')}${item(start + 9, `job-${start + 9}`, '', 'Vancouver, WA')}</ul>`;
      const malformedFull = await neogov.fetch(entry, { fetchText: async (url) => { calls.push(url); const p = pageNo(url); return p === 1 ? pageOf(10, 10) : p === 2 ? withBadCard(20) : pageOf(30, 4); }, sleep: noSleep });
      if (calls.length === 3 && malformedFull.length === 23 && !boardTruncation(malformedFull)) pass('neogov.fetch() reads past a full page with one malformed card (it is not a short page)');
      else fail(`neogov.fetch() full page with a malformed card: ${calls.length} calls, ${malformedFull.length} jobs`);

      // ctx.maxPages (health probe): one list request, silent and unmarked
      calls = [];
      const probed = await neogov.fetch(entry, { ...bigCtx(), maxPages: 1 });
      if (calls.length === 1 && probed.truncated === undefined && errors.length === 0) pass('neogov.fetch() stops after ctx.maxPages (1) list request, silent and unmarked');
      else fail(`neogov.fetch() ctx.maxPages:1 made ${calls.length} calls, truncated=${JSON.stringify(probed.truncated)}`);

      // max_pages: 1 on the entry: the probe's one page is also the entry's last.
      // It is still a probe, so nothing warns and nothing is marked (#7180).
      calls = [];
      const probedAtCap = await neogov.fetch({ ...entry, max_pages: 1 }, { ...bigCtx(), maxPages: 1 });
      if (calls.length === 1 && probedAtCap.truncated === undefined && errors.length === 0) pass('neogov.fetch() warns nothing and marks nothing for a probe on a max_pages: 1 entry');
      else fail(`neogov.fetch() probe at max_pages: 1 made ${calls.length} calls, truncated=${JSON.stringify(probedAtCap.truncated)}, errors ${JSON.stringify(errors)}`);
    } finally {
      console.error = realError;
    }

    // unwrapped rejection while probing
    class ProbeSentinel extends Error {}
    const sentinel = new ProbeSentinel('budget');
    try {
      await neogov.fetch(entry, { fetchText: async () => { throw sentinel; }, sleep: noSleep, maxPages: 1 });
      fail('neogov.fetch() should reject when ctx.fetchText rejects');
    } catch (e) {
      if (e === sentinel) pass('neogov.fetch() propagates a ctx.fetchText rejection unwrapped during a probe');
      else fail(`neogov.fetch() wrapped the rejection: ${e?.constructor?.name}: ${e?.message}`);
    }

    // transient failure on page 2 that retry cannot clear → page 1 is kept and
    // the board is reported partly read (fetch-error), never returned as whole
    calls = [];
    ctx = {
      fetchText: async (url) => {
        calls.push(url);
        if (pageNo(url) === 1) return pageOf(0, 10);
        const e = new Error('HTTP 503'); e.status = 503; throw e;
      },
      sleep: noSleep,
    };
    {
      const realError = console.error; const errs = []; console.error = (...a) => errs.push(a.join(' '));
      try {
        const jobs = await neogov.fetch(entry, ctx);
        if (jobs.length === 10 && jobs.truncated?.reason === 'fetch-error' && calls.length === 4 && errs.some((l) => /partly read \(fetch-error/.test(l))) pass('neogov.fetch() retries the failing page, then keeps page 1 reported partly read (fetch-error)');
        else fail(`neogov.fetch() page-2 failure: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, ${calls.length} calls`);
      } catch (e) { fail(`neogov.fetch() page-2 failure threw: ${e.message}`); }
      finally { console.error = realError; }
    }

    // a wrong agency slug is answered with a redirect, which redirect:'error' turns into a failure
    try {
      await neogov.fetch(entry, { fetchText: async () => { const e = new TypeError('fetch failed'); e.cause = new Error('unexpected redirect'); throw e; }, sleep: noSleep });
      fail('neogov.fetch() should fail on a refused redirect');
    } catch (e) { pass('neogov.fetch() surfaces a refused redirect (wrong agency slug) as an error, not an empty board'); }
  } finally {
    console.warn = realWarn;
  }
} catch (e) {
  fail(`neogov provider tests crashed: ${e.stack || e.message}`);
}
