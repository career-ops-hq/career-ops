// tests/providers/internshala.test.mjs — direct provider-contract tests.
// Covers the id/detect/fetch contract scan.mjs calls, and the pure parse
// helpers (parseSalaryText, parseCard, parseJobsPayload, parseJobPostingLd)
// on inline fixtures, so no network is needed for the unit path.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — internshala');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/internshala.mjs')).href);
  const internshala = mod.default;

  if (internshala.id === 'internshala') pass('internshala.id is "internshala"');
  else fail(`internshala.id is ${JSON.stringify(internshala.id)}`);

  // detect() — positive: an internshala.com jobs URL.
  const hit = internshala.detect({ name: 'X', careers_url: 'https://internshala.com/jobs' });
  if (hit && hit.url === 'https://internshala.com/jobs_ajax/page-1') {
    pass('internshala.detect() resolves an internshala.com careers_url to the jobs_ajax listing');
  } else {
    fail(`internshala.detect() returned ${JSON.stringify(hit)}`);
  }

  // detect() — negative: non-internshala host.
  if (internshala.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('internshala.detect() returns null for a non-internshala careers_url');
  } else {
    fail('internshala.detect() should return null for non-internshala URLs');
  }

  // detect() — spoof: hostname suffix must not match.
  if (internshala.detect({ name: 'X', careers_url: 'https://internshala.com.evil.example/jobs' }) === null) {
    pass('internshala.detect() rejects a hostname-suffix spoof');
  } else {
    fail('internshala.detect() must NOT detect hostname-suffix spoofs');
  }

  // detect() — the internships board is a separate source and must not be claimed.
  if (internshala.detect({ name: 'X', careers_url: 'https://internshala.com/internships_ajax/' }) === null) {
    pass('internshala.detect() returns null for the internships board route');
  } else {
    fail('internshala.detect() must NOT detect the /internships_ajax/ route');
  }

  // filterPath() — keyword / location / combined URL segment building.
  if (mod.filterPath({}) === '') {
    pass('filterPath() returns "" for a full-board entry');
  } else {
    fail(`filterPath({}) returned ${JSON.stringify(mod.filterPath({}))}`);
  }
  if (mod.filterPath({ searchKeywords: 'Software Development' }) === '/software-development-jobs') {
    pass('filterPath() builds a keyword slug');
  } else {
    fail(`filterPath(keyword) returned ${JSON.stringify(mod.filterPath({ searchKeywords: 'Software Development' }))}`);
  }
  if (mod.filterPath({ searchKeywords: 'Python', searchLocation: 'Bangalore' }) === '/python-jobs-in-bangalore') {
    pass('filterPath() combines keyword + city');
  } else {
    fail(`filterPath(kw+city) returned ${JSON.stringify(mod.filterPath({ searchKeywords: 'Python', searchLocation: 'Bangalore' }))}`);
  }
  if (mod.filterPath({ searchLocation: 'Pune' }) === '/jobs-in-pune') {
    pass('filterPath() supports location-only (jobs-in-<city>)');
  } else {
    fail(`filterPath(location) returned ${JSON.stringify(mod.filterPath({ searchLocation: 'Pune' }))}`);
  }
  // URL-encoding of reserved characters in filter segments.
  if (mod.filterPath({ searchKeywords: 'C#' }) === '/c%23-jobs') {
    pass('filterPath() URL-encodes reserved characters in the keyword');
  } else {
    fail(`filterPath(C#) returned ${JSON.stringify(mod.filterPath({ searchKeywords: 'C#' }))}`);
  }

  // parseSalaryText — INR ranges, annual vs monthly.
  const annual = mod.parseSalaryText('₹ 2,40,000 - 3,60,000');
  if (annual && annual.min === 240000 && annual.max === 360000 && annual.currency === 'INR' && annual.period === 'year') {
    pass('parseSalaryText annualizes an INR range');
  } else {
    fail(`parseSalaryText annual returned ${JSON.stringify(annual)}`);
  }

  const monthly = mod.parseSalaryText('₹ 30,000 - 50,000 /month');
  if (monthly && monthly.min === 360000 && monthly.max === 600000) {
    pass('parseSalaryText annualizes a /month range');
  } else {
    fail(`parseSalaryText monthly returned ${JSON.stringify(monthly)}`);
  }

  if (mod.parseSalaryText('Not disclosed') === undefined) {
    pass('parseSalaryText returns undefined for no-salary text');
  } else {
    fail('parseSalaryText should return undefined for non-salary text');
  }

  // Unsupported decimal notation (₹ 2.4 - 3.6 LPA) must not become a wrong range.
  if (mod.parseSalaryText('₹ 2.4 - 3.6 LPA') === undefined) {
    pass('parseSalaryText returns undefined for decimal LPA notation');
  } else {
    fail('parseSalaryText must NOT parse decimal LPA into a range');
  }

  // parseCard — a minimal job card fixture (fields the live page carries).
  const cardHtml = `<div class="container-fluid individual_internship logged_out_jd_summary" id="individual_internship_3339731" internshipId="3339731" employment_type="job" data-href='/job/detail/sales-associate-job-in-mumbai-at-uniacco1795436472'>
    <div class="internship-heading-container">
      <h2 class="job-internship-name"><a class="job-title-href" href="/job/detail/sales-associate-job-in-mumbai-at-uniacco1795436472">Sales Associate</a></h2>
      <div class="heading_6 company_name"><p class="company-name">UniAcco</p></div>
    </div>
    <div class="individual_internship_details individual_internship_job">
      <div class="detail-row-1">
        <p class="row-1-item locations"><i class="ic-16-map-pin"></i><span><a>Mumbai</a></span></p>
        <div class="row-1-item"><i class="ic-16-money"></i><span class="desktop">₹ 3,60,000 - 3,96,000</span></div>
      </div>
      <div class="about_job"><div class="ic-16-assignment icon"></div><div class="text">Key Responsibilities: acquire leads.</div></div>
    </div>
  </div>`;
  const row = mod.parseCard(cardHtml, 'https://internshala.com/jobs_ajax/page-1');
  if (row && row.title === 'Sales Associate' && row.company === 'UniAcco' && row.location === 'Mumbai' && row.salary?.min === 360000) {
    pass('parseCard extracts title/company/location/salary from a card fixture');
  } else {
    fail(`parseCard returned ${JSON.stringify(row)}`);
  }
  if (row && row.url === 'https://internshala.com/job/detail/sales-associate-job-in-mumbai-at-uniacco1795436472') {
    pass('parseCard builds host-locked detail URL');
  } else {
    fail(`parseCard url is ${JSON.stringify(row?.url)}`);
  }
  // listingIdentity comes from the card's internshipId attribute (object shape).
  if (row && row.listingIdentity?.ats_provider === 'internshala' && row.listingIdentity?.posting_id === '3339731' && row.listingIdentity?.board_slug === 'jobs') {
    pass('parseCard sets listingIdentity object from the internshipId attribute');
  } else {
    fail(`parseCard listingIdentity is ${JSON.stringify(row?.listingIdentity)}`);
  }
  // The about-job teaser must not be exposed as the description.
  if (row && !Object.prototype.hasOwnProperty.call(row, 'description')) {
    pass('parseCard does not expose the about-job teaser as description');
  } else {
    fail('parseCard must not set description from the teaser');
  }

  // parseCard — a bare card with no detail href must yield null.
  if (mod.parseCard('<div class="container-fluid individual_internship">no link</div>', 'u') === null) {
    pass('parseCard returns null for a card with no detail href');
  } else {
    fail('parseCard should return null when there is no detail href');
  }

  // parseCard — a card with an empty employer must be rejected.
  const emptyCompanyCard = `<div class="container-fluid individual_internship" id="individual_internship_5" internshipId="5" data-href='/job/detail/some-role-in-delhi-at-acme1234567'>
    <h2 class="job-internship-name"><a href="/job/detail/some-role-in-delhi-at-acme1234567">Some Role</a></h2>
    <div class="heading_6 company_name"><p class="company-name">  </p></div>
  </div>`;
  if (mod.parseCard(emptyCompanyCard, 'u') === null) {
    pass('parseCard rejects a card with an empty employer');
  } else {
    fail('parseCard should return null when the employer is empty');
  }

  // parseJobPostingLd — inline JobPosting JSON-LD fixture.
  const detailHtml = `<html><script type="application/ld+json">{"@context":"https://schema.org/","@type":"JobPosting","title":"Sales Associate","description":"<p>Full role description.</p>"}</script></html>`;
  const ld = mod.parseJobPostingLd(detailHtml);
  if (ld && ld.title === 'Sales Associate' && ld.description.includes('Full role description')) {
    pass('parseJobPostingLd extracts title + description from JSON-LD fixture');
  } else {
    fail(`parseJobPostingLd returned ${JSON.stringify(ld)}`);
  }

  // parseJobsPayload — { rows, rawCount } shape + empty-list tail page behavior.
  const payload = JSON.stringify({ internship_list_html: cardHtml + cardHtml });
  const parsed = mod.parseJobsPayload(payload, 'https://internshala.com/jobs_ajax/page-1');
  if (parsed.rows.length === 2 && parsed.rawCount === 2) pass('parseJobsPayload parses two cards from one payload');
  else fail(`parseJobsPayload returned ${JSON.stringify(parsed)}`);

  const emptyPayload = JSON.stringify({ internship_list_html: '' });
  const emptyParsed = mod.parseJobsPayload(emptyPayload, 'https://internshala.com/jobs_ajax/page-140');
  if (emptyParsed.rows.length === 0 && emptyParsed.rawCount === 0) {
    pass('parseJobsPayload returns empty rows/rawCount for an empty tail page');
  } else {
    fail(`parseJobsPayload empty returned ${JSON.stringify(emptyParsed)}`);
  }

  // fetch() — offline stub-context contract test (maintainer request).
  // A populated page followed by an empty page: the walk stops at the empty
  // tail, requests page-1 then page-2, uses redirect:'error', paces 1000 ms
  // between the two pages, and returns the one normalized row.
  const fetchedUrls = [];
  const sleepCalls = [];
  const stubCtx = {
    maxPages: 5,
    fetchText: async (url, opts) => {
      fetchedUrls.push({ url, opts });
      const m = url.match(/page-(\d+)/);
      const page = m ? Number(m[1]) : 1;
      return page === 1
        ? JSON.stringify({ internship_list_html: cardHtml })
        : JSON.stringify({ internship_list_html: '' });
    },
    sleep: async (ms) => { sleepCalls.push(ms); },
  };
  const fetched = await internshala.fetch({}, stubCtx);
  if (fetched.length === 1 && fetched[0].title === 'Sales Associate') {
    pass('fetch() returns the populated page rows and stops at the empty tail');
  } else {
    fail(`fetch() returned ${fetched.length} rows`);
  }
  const reqUrls = fetchedUrls.map((r) => r.url);
  if (reqUrls.length === 2 && reqUrls[0].endsWith('/jobs_ajax/page-1') && reqUrls[1].endsWith('/jobs_ajax/page-2')) {
    pass('fetch() requests page-1 then page-2 and stops at the empty tail');
  } else {
    fail(`fetch() requested ${JSON.stringify(reqUrls)}`);
  }
  if (fetchedUrls.every((r) => r.opts && r.opts.redirect === 'error')) {
    pass('fetch() uses redirect:"error" on every page request');
  } else {
    fail('fetch() must request with redirect:"error"');
  }
  if (sleepCalls.length === 1 && sleepCalls[0] === 1000) {
    pass('fetch() paces 1000 ms between the populated pages');
  } else {
    fail(`fetch() sleep calls ${JSON.stringify(sleepCalls)}`);
  }

  // fetch() — pagination ends only on proof of the board's end
  // (providers/_paginate.mjs). The old walk stopped at 200 pages; a 650-page
  // board (3.25x the old cap, 5 cards a page) is read whole and ends on the
  // empty page past it.
  const cardN = (n) => cardHtml.replaceAll('uniacco1795436472', `uniacco${1000000000 + n}`).replaceAll('3339731', String(n));
  const PAGES = 650;
  const bigCtx = (calls, extra = {}) => ({
    fetchText: async (url) => {
      calls.n++;
      const page = Number(url.match(/page-(\d+)/)[1]);
      const html = page > PAGES ? '' : Array.from({ length: 5 }, (_, i) => cardN((page - 1) * 5 + i)).join('');
      return JSON.stringify({ internship_list_html: html });
    },
    sleep: async () => {},
    ...extra,
  });
  {
    let calls = { n: 0 };
    const big = await captureConsoleErrors(() => internshala.fetch({ name: 'Big' }, bigCtx(calls)));
    if (big.result.length === PAGES * 5 && new Set(big.result.map((j) => j.url)).size === PAGES * 5 && calls.n === PAGES + 1 && big.errors.length === 0 && !boardTruncation(big.result)) {
      pass('fetch() reads a 650-page board (past the old 200-page cap) whole, ending on the empty page');
    } else {
      fail(`fetch() big board: ${big.result.length} rows, ${calls.n} requests, errors=${JSON.stringify(big.errors)}`);
    }

    calls = { n: 0 };
    const probe = await captureConsoleErrors(() => internshala.fetch({ name: 'Probe' }, bigCtx(calls, { maxPages: 1 })));
    if (probe.result.length === 5 && calls.n === 1 && probe.errors.length === 0 && !boardTruncation(probe.result)) {
      pass('fetch() probe (ctx.maxPages: 1) reads one page, unreported');
    } else {
      fail(`fetch() probe: ${probe.result.length} rows, ${calls.n} requests, errors=${JSON.stringify(probe.errors)}`);
    }

    calls = { n: 0 };
    const sample = await captureConsoleErrors(() => internshala.fetch({ name: 'Sampled', max_pages: 3 }, bigCtx(calls)));
    const t = boardTruncation(sample.result);
    if (sample.result.length === 15 && calls.n === 3 && t?.reason === 'entry-limit' && sample.errors.some((e) => /Sampled partly read \(entry-limit/.test(String(e)))) {
      pass('fetch() entry max_pages is a reported partial read (entry-limit), never silent');
    } else {
      fail(`fetch() entry max_pages: ${sample.result.length} rows, ${calls.n} requests, t=${JSON.stringify(t)}, errors=${JSON.stringify(sample.errors)}`);
    }

    // A server that ignores the page number (same cards forever) ends on the repeated page.
    calls = { n: 0 };
    const loop = await internshala.fetch({ name: 'Loop' }, { fetchText: async () => { calls.n++; return JSON.stringify({ internship_list_html: cardN(1) + cardN(2) }); }, sleep: async () => {} });
    if (loop.length === 2 && calls.n === 2) pass('fetch() stops on a page of already-seen cards');
    else fail(`fetch() looping server: ${loop.length} rows, ${calls.n} requests`);

    // The same, with a card that has no detail link: its key is a stable
    // fingerprint of the card, so the re-served page still reads as repeated
    // (a per-request position key would look new forever, to the safety ceiling).
    calls = { n: 0 };
    const linkless = '<div class="container-fluid individual_internship">no link</div>';
    const loop2 = await internshala.fetch({ name: 'Loop' }, { fetchText: async () => { calls.n++; return JSON.stringify({ internship_list_html: cardN(1) + linkless }); }, sleep: async () => {} });
    if (loop2.length === 1 && calls.n === 2 && loop2.truncated?.reason === 'repeated-page') pass('fetch() stops on a re-served page holding a card with no detail link, as a partial read');
    else fail(`fetch() looping server with a linkless card: ${loop2.length} rows, ${calls.n} requests`);
  }

  // fetch() — malformed envelope must reject, not silently return zero jobs.
  let rejected = false;
  try {
    await internshala.fetch({}, {
      maxPages: 2,
      fetchText: async () => 'not json at all',
      sleep: async () => {},
    });
  } catch {
    rejected = true;
  }
  if (rejected) {
    pass('fetch() rejects a malformed response envelope');
  } else {
    fail('fetch() must reject a malformed envelope instead of returning zero jobs');
  }
} catch (e) {
  fail(`internshala provider import or assertion crashed: ${e?.stack || e}`);
}
