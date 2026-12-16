// tests/providers/empfehlungsbund.test.mjs
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — Empfehlungsbund (public SSR search)');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/empfehlungsbund.mjs')).href);
  const { resolveProvider } = await import(pathToFileURL(join(ROOT, 'providers/_registry.mjs')).href);
  const provider = mod.default;
  const { resolveSearchUrl, parseJobCards, parseApplyCardLink, clean } = mod;

  if (provider.id === 'empfehlungsbund') pass('empfehlungsbund.id is "empfehlungsbund"');
  else fail(`empfehlungsbund.id is ${JSON.stringify(provider.id)}`);

  const apiHit = provider.detect({ name: 'Empfehlungsbund', api: 'https://www.empfehlungsbund.de/jobs/search?q=java' });
  const careersHit = provider.detect({ name: 'Empfehlungsbund', careers_url: 'https://en.empfehlungsbund.de/jobs/search' });
  if (apiHit?.url === 'https://www.empfehlungsbund.de/jobs/search?q=java'
      && careersHit?.url === 'https://en.empfehlungsbund.de/jobs/search') {
    pass('empfehlungsbund.detect() claims recognized api and careers_url entries');
  } else {
    fail(`empfehlungsbund.detect() trusted URLs = ${JSON.stringify({ apiHit, careersHit })}`);
  }

  const detectMisses = [
    provider.detect({ name: 'X' }),
    provider.detect({ name: 'Untrusted', careers_url: 'https://evil.example/jobs/search' }),
    provider.detect({ name: 'Path spoof', careers_url: 'https://evil.example/en.empfehlungsbund.de/jobs/search' }),
    provider.detect({ name: 'Suffix spoof', careers_url: 'https://www.empfehlungsbund.de.evil.example/jobs/search' }),
    provider.detect({ name: 'HTTP', careers_url: 'http://en.empfehlungsbund.de/jobs/search' }),
    provider.detect({ name: 'Non-string', careers_url: 42 }),
    provider.detect({ name: 'Malformed', api: 'not a valid url' }),
    provider.detect(null),
  ];
  if (detectMisses.every(hit => hit === null)) {
    pass('empfehlungsbund.detect() returns null for missing, spoofed, http, non-string, and malformed inputs');
  } else {
    fail(`empfehlungsbund.detect() misses = ${JSON.stringify(detectMisses)}`);
  }

  const resolved = resolveProvider(
    { name: 'Empfehlungsbund', careers_url: 'https://en.empfehlungsbund.de/jobs/search' },
    new Map([['empfehlungsbund', provider]]),
  );
  if (resolved && 'provider' in resolved && resolved.provider === provider) {
    pass('provider registry dispatches empfehlungsbund.detect() for trusted URLs');
  } else {
    fail(`provider registry did not dispatch empfehlungsbund.detect(): ${JSON.stringify(resolved)}`);
  }

  if (resolveSearchUrl({ api: 'https://www.empfehlungsbund.de/jobs/search?q=java' }) === 'https://en.empfehlungsbund.de/jobs/search?q=java') {
    pass('resolveSearchUrl() routes the trusted German URL to the Node-accessible public search and preserves its query');
  } else {
    fail('resolveSearchUrl() should route to the Node-accessible public search and preserve its query');
  }
  if (resolveSearchUrl({ careers_url: 'https://www.empfehlungsbund.de/' }) === 'https://en.empfehlungsbund.de/jobs/search') {
    pass('resolveSearchUrl() maps the trusted portal root to the canonical search URL');
  } else {
    fail('resolveSearchUrl() should map the portal root to /jobs/search');
  }
  if (resolveSearchUrl({ api: 'https://www.empfehlungsbund.de.evil.test/jobs/search' }) === null) {
    pass('resolveSearchUrl() rejects a suffix-spoofed host');
  } else {
    fail('resolveSearchUrl() should reject a suffix-spoofed host');
  }

  const card = (id, company, title, location) =>
    `<div class="job-element bg-white"><a title="${company}" href="/partner_profil/${id}">logo</a>` +
    `<h3 class="text-start"><a class="stretched-link" href="/jobs/${id}/${title.toLowerCase().replace(/\\s+/g, '-')}">${title}</a></h3>` +
    `<div class="text-muted small">${location}</div></div>`;
  const pageHtml = '<html>'
    + card('303008', 'MGM &amp; Co.', 'Junior Softwareentwickler (m/w/d)', 'Aachen, Berlin')
    + card('303009', 'Example GmbH', 'IT Support', 'Leipzig')
    + '</html>';
  const rows = parseJobCards(pageHtml, 'https://en.empfehlungsbund.de');
  if (rows.length === 2) pass('parseJobCards() extracts one row per job card');
  else fail(`parseJobCards() returned ${rows.length} rows, expected 2`);
  if (rows[0]?.id === '303008' && rows[0]?.title === 'Junior Softwareentwickler (m/w/d)'
      && rows[0]?.company === 'MGM & Co.' && rows[0]?.location === 'Aachen, Berlin'
      && rows[0]?.url === 'https://en.empfehlungsbund.de/jobs/303008/junior%20softwareentwickler%20(m/w/d)') {
    pass('parseJobCards() maps canonical URL, title, employer, and multi-city location');
  } else {
    fail(`parseJobCards() first row = ${JSON.stringify(rows[0])}`);
  }
  if (parseJobCards(card('3', 'Co', 'Bad', 'Berlin').replace('/jobs/3/', 'https://evil.test/jobs/3/'), 'https://en.empfehlungsbund.de').length === 0) {
    pass('parseJobCards() drops off-host job links');
  } else {
    fail('parseJobCards() should drop off-host job links');
  }
  if (parseJobCards('<html>no job cards</html>', 'https://en.empfehlungsbund.de').length === 0) {
    pass('parseJobCards() returns [] for card-less HTML');
  } else {
    fail('parseJobCards() should return [] for card-less HTML');
  }

  const pages = [pageHtml, card('303009', 'Example GmbH', 'IT Support', 'Leipzig')];
  const requested = [];
  let searchCalls = 0;
  const jobs = await provider.fetch(
    { name: 'Empfehlungsbund', api: 'https://en.empfehlungsbund.de/jobs/search?fid=0', max_pages: 5 },
    {
      sleep: async () => {},
      fetchText: async (url, options) => {
        requested.push({ url, redirect: options?.redirect });
        if (url.includes('/jobs/search')) return pages[searchCalls++] ?? pages[1];
        return '<html></html>';
      },
    },
  );
  if (jobs.length === 2 && searchCalls === 2) pass('fetch() stops when the next page has no fresh job IDs');
  else fail(`fetch() returned ${jobs.length} jobs after ${searchCalls} search calls`);
  if (requested[0]?.url === 'https://en.empfehlungsbund.de/jobs/search?fid=0&page=1'
      && requested[1]?.url === 'https://en.empfehlungsbund.de/jobs/search?fid=0&page=2') {
    pass('fetch() retains configured query parameters while paging');
  } else {
    fail(`fetch() requested ${JSON.stringify(requested.map(({ url }) => url))}`);
  }
  if (requested.every(({ redirect }) => redirect === 'error')) pass('fetch() passes redirect:"error" for every request');
  else fail(`fetch() redirect options = ${JSON.stringify(requested)}`);

  // A board card without a partner name has no verified employer and must not
  // become a candidate listing.
  const noPartnerHtml = '<div id="search_btn"></div><div class="job-element bg-white">'
    + '<h3><a class="stretched-link" href="/jobs/303010/unknown-employer">Support Engineer</a></h3>'
    + '<div class="text-muted small">Remote</div></div>';
  if (parseJobCards(noPartnerHtml, 'https://en.empfehlungsbund.de').length === 0) {
    pass('parseJobCards() drops a card that does not expose an employer');
  } else {
    fail('parseJobCards() must drop cards without an employer');
  }
  const mixedPartnerJobs = await provider.fetch(
    { name: 'Empfehlungsbund', max_pages: 1 },
    {
      sleep: async () => {},
      fetchText: async (url) => (url.includes('/jobs/search') ? noPartnerHtml + card('303011', 'Valid Co', 'QA Engineer', 'Berlin') : '<html></html>'),
    },
  );
  if (mixedPartnerJobs.length === 1 && mixedPartnerJobs[0].company === 'Valid Co') {
    pass('fetch() drops a card that does not expose an employer');
  } else {
    fail(`fetch() must drop cards without an employer: ${JSON.stringify(mixedPartnerJobs)}`);
  }

  // Default pagination traverses beyond 3 pages until results end.
  let multiCalls = 0;
  const multiJobs = await provider.fetch(
    { name: 'Empfehlungsbund' },
    {
      sleep: async () => {},
      fetchText: async (url) => {
        if (!url.includes('/jobs/search')) return '<html></html>';
        multiCalls++;
        return multiCalls <= 4 ? card(String(400000 + multiCalls), 'Co GmbH', `Role ${multiCalls}`, 'Berlin') : '<div id="search_btn"></div>';
      },
    },
  );
  if (multiJobs.length === 4 && multiCalls === 5 && !multiJobs.truncated) {
    pass('fetch() traverses past 3 pages by default until an empty page ends pagination');
  } else {
    fail(`fetch() default pagination returned ${multiJobs.length} jobs in ${multiCalls} calls, truncated=${JSON.stringify(multiJobs.truncated)}`);
  }

  // ctx.maxPages: 1 health probe stops after 1 request without warning, truncation mark, or detail fetches.
  const origError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const probeUrls = [];
    const probeJobs = await provider.fetch(
      { name: 'Empfehlungsbund', max_pages: 5 },
      {
        maxPages: 1,
        fetchText: async (url) => {
          probeUrls.push(url);
          return card(String(500000 + probeUrls.length), 'Co GmbH', `Probe ${probeUrls.length}`, 'Berlin');
        },
      },
    );
    if (probeUrls.length === 1 && probeJobs.length === 1 && !probeJobs.truncated && errors.length === 0) {
      pass('fetch() honors ctx.maxPages=1 with 1 list request, 0 detail fetches, no warning, and no truncated mark');
    } else {
      fail(`fetch() ctx.maxPages=1 urls=${JSON.stringify(probeUrls)}, jobs=${probeJobs.length}, truncated=${JSON.stringify(probeJobs.truncated)}, errors=${JSON.stringify(errors)}`);
    }

    // entry.max_pages is an explicit sample: honoured, and reported as a partial read (entry-limit).
    errors.length = 0;
    let cappedCalls = 0;
    const cappedJobs = await provider.fetch(
      { name: 'Empfehlungsbund', max_pages: 2 },
      {
        sleep: async () => {},
        fetchText: async (url) => {
          if (!url.includes('/jobs/search')) return '<html></html>';
          cappedCalls++;
          return card(String(600000 + cappedCalls), 'Co GmbH', `Capped ${cappedCalls}`, 'Munich');
        },
      },
    );
    if (cappedCalls === 2 && cappedJobs.length === 2
        && cappedJobs.truncated?.reason === 'entry-limit' && cappedJobs.truncated?.fetched === 2
        && errors.some(line => /empfehlungsbund: Empfehlungsbund partly read \(entry-limit/.test(line))) {
      pass('fetch() reports entry.max_pages as a partial read (entry-limit) when it stops fresh pages');
    } else {
      fail(`fetch() capped calls=${cappedCalls}, truncated=${JSON.stringify(cappedJobs.truncated)}, errors=${JSON.stringify(errors)}`);
    }
  } finally {
    console.error = origError;
  }

  // parseApplyCardLink() — encoded data-job extraction & validation.
  const applyPage = (dataJobAttr) =>
    `<div id="apply_form"><div class="card"><apply-card data-is-open="true" data-job="${dataJobAttr}"></apply-card></div></div>`;
  const encodedPayload = '{&quot;title&quot;:&#34;Dev&#x27;s Role&#34;,&quot;link&quot;:&quot;https://karriere.example.de/job/1?a=1&amp;b=2&quot;}';
  if (parseApplyCardLink(applyPage(encodedPayload)) === 'https://karriere.example.de/job/1?a=1&b=2') {
    pass('parseApplyCardLink() decodes &quot;, &#34;, &amp;, &#x27; and extracts https link');
  } else {
    fail(`parseApplyCardLink() encoded = ${JSON.stringify(parseApplyCardLink(applyPage(encodedPayload)))}`);
  }

  const applyInvalidCases = [
    ['null link', applyPage('{&quot;link&quot;:null}')],
    ['empty link', applyPage('{&quot;link&quot;:&quot;   &quot;}')],
    ['missing apply-card', '<div id="apply_form"><div>no card</div></div>'],
    ['missing #apply_form', '<apply-card data-job="{&quot;link&quot;:&quot;https://karriere.example.de/job/1&quot;}"></apply-card>'],
    ['http link', applyPage('{&quot;link&quot;:&quot;http://karriere.example.de/job/1&quot;}')],
    ['malformed URL', applyPage('{&quot;link&quot;:&quot;not a url&quot;}')],
    ['credentials in URL', applyPage('{&quot;link&quot;:&quot;https://user:pass@karriere.example.de/job/1&quot;}')],
  ];
  if (applyInvalidCases.every(([, html]) => parseApplyCardLink(html) === null)) {
    pass('parseApplyCardLink() returns null for null, empty, missing, http://, malformed, and credentialed URLs');
  } else {
    fail(`parseApplyCardLink() invalid cases failed: ${JSON.stringify(applyInvalidCases.map(([label, html]) => [label, parseApplyCardLink(html)]))}`);
  }

  // Detail resolution: one rejects while another resolves; sleep runs only between detail fetches.
  const detailEvents = [];
  const detailJobs = await provider.fetch(
    { name: 'Empfehlungsbund', max_pages: 1 },
    {
      sleep: async (ms) => { detailEvents.push(`sleep:${ms}`); },
      fetchText: async (url) => {
        if (url.includes('/jobs/search')) return pageHtml;
        detailEvents.push(`detail:${url}`);
        if (url.includes('/jobs/303008/')) {
          return applyPage('{&quot;link&quot;:&quot;https://careers.mgm.example/jobs/303008&quot;}');
        }
        const err = new Error('HTTP 404 Not Found');
        err.status = 404;
        throw err;
      },
    },
  );
  if (detailJobs[0]?.url === 'https://careers.mgm.example/jobs/303008'
      && detailJobs[1]?.url === 'https://en.empfehlungsbund.de/jobs/303009/it%20support') {
    pass('fetch() resolves employer link and falls back to Empfehlungsbund URL when a detail fetch rejects');
  } else {
    fail(`fetch() detail resolution urls = ${JSON.stringify(detailJobs.map(j => j.url))}`);
  }
  if (detailEvents.length === 3
      && detailEvents[0].startsWith('detail:')
      && detailEvents[1].startsWith('sleep:')
      && detailEvents[2].startsWith('detail:')) {
    pass('fetch() runs sleep between detail fetches and not before the first');
  } else {
    fail(`fetch() detailEvents = ${JSON.stringify(detailEvents)}`);
  }

  // Per-request timeout (timedOut: true / TimeoutError) falls back to Empfehlungsbund URL;
  // scan-level cancellation (ctx.signal.aborted / non-timeout AbortError) rethrows.
  const timedOutErr = new Error('request timed out');
  timedOutErr.name = 'AbortError';
  timedOutErr.timedOut = true;
  const timeoutFallbackJobs = await provider.fetch(
    { name: 'Empfehlungsbund', max_pages: 1 },
    {
      sleep: async () => {},
      fetchText: async (url) => {
        if (url.includes('/jobs/search')) return card('303011', 'Co GmbH', 'Role', 'Berlin');
        throw timedOutErr;
      },
    },
  );
  if (timeoutFallbackJobs.length === 1 && timeoutFallbackJobs[0].url === 'https://en.empfehlungsbund.de/jobs/303011/role') {
    pass('fetch() falls back to Empfehlungsbund URL when a detail fetch times out');
  } else {
    fail(`fetch() timeout fallback = ${JSON.stringify(timeoutFallbackJobs)}`);
  }

  let abortThrew = false;
  try {
    const cancelErr = new Error('scan cancelled');
    cancelErr.name = 'AbortError';
    await provider.fetch(
      { name: 'Empfehlungsbund', max_pages: 1 },
      {
        signal: { aborted: true },
        sleep: async () => {},
        fetchText: async (url) => {
          if (url.includes('/jobs/search')) return card('303011', 'Co GmbH', 'Role', 'Berlin');
          throw cancelErr;
        },
      },
    );
  } catch (err) {
    abortThrew = err?.name === 'AbortError';
  }
  if (abortThrew) pass('fetch() rethrows cancellation AbortError from detail fetch instead of falling back');
  else fail('fetch() should rethrow cancellation AbortError from detail fetch');

  // 5xx retry via fetchTextWithRetry on list and detail fetches.
  let listAttempts = 0;
  let detailAttempts = 0;
  const retryJobs = await provider.fetch(
    { name: 'Empfehlungsbund', max_pages: 1 },
    {
      sleep: async () => {},
      fetchText: async (url) => {
        if (url.includes('/jobs/search')) {
          listAttempts++;
          if (listAttempts === 1) {
            const err = new Error('HTTP 503 Service Unavailable');
            err.status = 503;
            throw err;
          }
          return card('303012', 'Retry GmbH', 'SRE', 'Berlin');
        }
        detailAttempts++;
        if (detailAttempts === 1) {
          const err = new Error('HTTP 502 Bad Gateway');
          err.status = 502;
          throw err;
        }
        return applyPage('{&quot;link&quot;:&quot;https://careers.retry.example/jobs/303012&quot;}');
      },
    },
  );
  if (listAttempts === 2 && detailAttempts === 2 && retryJobs[0]?.url === 'https://careers.retry.example/jobs/303012') {
    pass('fetch() retries 5xx errors on both list and detail requests via fetchTextWithRetry');
  } else {
    fail(`fetch() retry listAttempts=${listAttempts}, detailAttempts=${detailAttempts}, jobs=${JSON.stringify(retryJobs)}`);
  }

  // Sleep runs before list pages after page 1, not before page 1.
  const pageEvents = [];
  let pageSeq = 0;
  await provider.fetch(
    { name: 'Empfehlungsbund', max_pages: 2 },
    {
      maxPages: 2,
      sleep: async (ms) => { pageEvents.push(`sleep:${ms}`); },
      fetchText: async (url) => {
        pageSeq++;
        pageEvents.push(`list:${new URL(url).searchParams.get('page')}`);
        return card(String(700000 + pageSeq), 'Pace GmbH', `Role ${pageSeq}`, 'Berlin');
      },
    },
  );
  if (pageEvents[0] === 'list:1' && pageEvents[1] === 'sleep:150' && pageEvents[2] === 'list:2' && pageEvents.length === 3) {
    pass('fetch() sleeps 150ms before list pages after page 1 and not before page 1');
  } else {
    fail(`fetch() pageEvents = ${JSON.stringify(pageEvents)}`);
  }

  // No page cap (the old walk stopped at 100 pages): a 5,000-posting search over
  // 500 pages is read whole and ends on the empty page past it, unreported.
  const origErrBig = console.error;
  const bigErrors = [];
  console.error = (...args) => bigErrors.push(args.join(' '));
  try {
    const TOTAL = 5000, PER = 10;
    let listCalls = 0;
    const bigJobs = await provider.fetch(
      { name: 'Empfehlungsbund' },
      {
        sleep: async () => {},
        fetchText: async (url) => {
          if (!url.includes('/jobs/search')) return '<html></html>';
          listCalls++;
          const p = Number(new URL(url).searchParams.get('page'));
          let html = '<html><button id="search_btn"></button>';
          for (let k = 0; k < PER; k++) {
            const n = (p - 1) * PER + k;
            if (n < TOTAL) html += card(String(900000 + n), 'Big Co', `Role ${n}`, 'Berlin');
          }
          return `${html}</html>`;
        },
      },
    );
    if (bigJobs.length === TOTAL && new Set(bigJobs.map((j) => j.url)).size === TOTAL && listCalls === TOTAL / PER + 1
        && !boardTruncation(bigJobs) && bigErrors.length === 0) {
      pass('fetch() reads a 5,000-posting search (500 pages, past the old 100-page ceiling) whole, unreported');
    } else {
      fail(`fetch() big search: ${bigJobs.length} jobs, ${listCalls} list calls, truncated=${JSON.stringify(bigJobs.truncated)}, errors=${JSON.stringify(bigErrors.slice(0, 3))}`);
    }
  } finally {
    console.error = origErrBig;
  }

  // Linear-time clean() with many unclosed "<".
  const unclosedSuffix = '<'.repeat(50_000);
  const t0 = performance.now();
  const cleaned = clean(`<span>Engineer</span> ${unclosedSuffix}`);
  const elapsedMs = performance.now() - t0;
  if (cleaned === `Engineer ${unclosedSuffix}` && elapsedMs < 500) {
    pass(`clean() handles 50k unclosed "<" in linear time (${elapsedMs.toFixed(1)}ms)`);
  } else {
    fail(`clean() linear-time check failed: len=${cleaned.length}, elapsed=${elapsedMs.toFixed(1)}ms`);
  }

  // Decoy data-href / data-class / x-data-job attributes must not match.
  const decoyHtml = '<div data-class="job-element">'
    + '<a data-class="stretched-link" data-href="/jobs/999001/decoy" href="https://evil.test/nope">Decoy</a>'
    + '</div>'
    + '<div class="job-element bg-white">'
    + '<a title="Real Co" data-href="/partner_profil/999002" href="/partner_profil/999002">logo</a>'
    + '<h3><a data-class="stretched-link" class="stretched-link" data-href="/jobs/999003/wrong" href="/jobs/999002/real-role">Real Role</a></h3>'
    + '<div data-class="text-muted small" class="text-muted small">Hamburg</div>'
    + '</div>';
  const decoyRows = parseJobCards(decoyHtml, 'https://en.empfehlungsbund.de');
  if (decoyRows.length === 1 && decoyRows[0].id === '999002' && decoyRows[0].location === 'Hamburg') {
    pass('parseJobCards() ignores data-href and data-class decoys');
  } else {
    fail(`parseJobCards() decoyRows = ${JSON.stringify(decoyRows)}`);
  }
  const decoyApplyHtml = '<div id="apply_form"><apply-card x-data-job="{&quot;link&quot;:&quot;https://evil.example/x&quot;}" data-job="{&quot;link&quot;:&quot;https://real.example/job&quot;}"></apply-card></div>';
  if (parseApplyCardLink(decoyApplyHtml) === 'https://real.example/job') {
    pass('parseApplyCardLink() ignores x-data-job decoy');
  } else {
    fail(`parseApplyCardLink() decoy = ${JSON.stringify(parseApplyCardLink(decoyApplyHtml))}`);
  }

  // Card missing a field cannot borrow from later markup, followed by a complete card.
  const missingFieldHtml = '<div class="job-element">'
    + '<h3><a class="stretched-link" href="/jobs/888001/missing-co">Missing Co</a></h3>'
    + '</div>'
    + '<div class="outside"><a title="Trailing Co" href="/partner_profil/999">logo</a><div class="text-muted small">Nowhere</div></div>'
    + card('888002', 'Valid GmbH', 'Backend Dev', 'Dresden');
  const boundedRows = parseJobCards(missingFieldHtml, 'https://en.empfehlungsbund.de');
  if (boundedRows.length === 1 && boundedRows[0].id === '888002' && boundedRows[0].company === 'Valid GmbH') {
    pass('parseJobCards() bounds cards to balanced divs and skips card missing company');
  } else {
    fail(`parseJobCards() boundedRows = ${JSON.stringify(boundedRows)}`);
  }

  // Unclosed job-element div is skipped instead of slicing to EOF.
  const unclosedHtml = '<div class="job-element">'
    + '<a title="Unclosed Co" href="/partner_profil/777001">logo</a>'
    + '<h3><a class="stretched-link" href="/jobs/777001/unclosed">Unclosed</a></h3>'
    + '<div class="text-muted small">Berlin</div>';
  if (parseJobCards(unclosedHtml, 'https://en.empfehlungsbund.de').length === 0) {
    pass('parseJobCards() skips an unclosed job-element div');
  } else {
    fail('parseJobCards() should skip an unclosed job-element div');
  }

  // Blank body -> [], recognized empty page -> [], malformed non-empty page -> throws.
  const blankJobs = await provider.fetch({ name: 'Empfehlungsbund' }, { fetchText: async () => '   \n  ' });
  if (blankJobs.length === 0) pass('fetch() returns [] for a blank body');
  else fail(`fetch() blankJobs = ${JSON.stringify(blankJobs)}`);

  const emptyShellJobs = await provider.fetch({ name: 'Empfehlungsbund' }, { fetchText: async () => '<html><body><div id="domain_job_tiles"></div></body></html>' });
  if (emptyShellJobs.length === 0) pass('fetch() returns [] for a recognized empty search page');
  else fail(`fetch() emptyShellJobs = ${JSON.stringify(emptyShellJobs)}`);

  let malformedThrew = false;
  try {
    await provider.fetch({ name: 'Empfehlungsbund' }, { fetchText: async () => '<html><body>Access denied</body></html>' });
  } catch (err) {
    malformedThrew = /unrecognized search page response/i.test(err.message);
  }
  if (malformedThrew) pass('fetch() throws a descriptive error on unrecognized non-empty HTML');
  else fail('fetch() should throw on unrecognized non-empty HTML');

  let linksNoRowsThrew = false;
  try {
    await provider.fetch(
      { name: 'Empfehlungsbund' },
      { fetchText: async () => '<div id="domain_job_tiles"><a href="/jobs/303099/broken-markup">Job</a></div>' },
    );
  } catch (err) {
    linksNoRowsThrew = /has posting links but 0 parsed cards/i.test(err.message);
  }
  if (linksNoRowsThrew) pass('fetch() throws when a recognized search page has posting links but 0 parsed cards');
  else fail('fetch() should throw when a recognized search page has posting links but 0 parsed cards');
} catch (err) {
  fail(`empfehlungsbund provider tests crashed: ${err.message}`);
}
