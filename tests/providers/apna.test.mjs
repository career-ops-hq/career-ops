// tests/providers/apna.test.mjs — direct provider-contract tests.
// Covers the id/detect/fetch contract scan.mjs calls, and the pure parse
// helpers (parseSalaryText, parseCard, parseListingHtml, parseJobPostingLd)
// on inline fixtures, so no network is needed for the unit path.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — apna');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/apna.mjs')).href);
  const apna = mod.default;

  if (apna.id === 'apna') pass('apna.id is "apna"');
  else fail(`apna.id is ${JSON.stringify(apna.id)}`);

  // detect() — positive: an apna.co jobs URL.
  const hit = apna.detect({ name: 'X', careers_url: 'https://apna.co/jobs' });
  if (hit && hit.url === 'https://apna.co/jobs') {
    pass('apna.detect() resolves an apna.co careers_url to the /jobs listing');
  } else {
    fail(`apna.detect() returned ${JSON.stringify(hit)}`);
  }

  // detect() — negative: non-apna host.
  if (apna.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('apna.detect() returns null for a non-apna careers_url');
  } else {
    fail('apna.detect() should return null for non-apna URLs');
  }

  // detect() — spoof: hostname suffix must not match.
  if (apna.detect({ name: 'X', careers_url: 'https://apna.co.evil.example/jobs' }) === null) {
    pass('apna.detect() rejects a hostname-suffix spoof');
  } else {
    fail('apna.detect() must NOT detect hostname-suffix spoofs');
  }

  // parseSalaryText — INR monthly range annualized x12.
  const salary = mod.parseSalaryText('₹50,000 - ₹1,49,999');
  if (salary && salary.min === 600000 && salary.max === 1799988 && salary.currency === 'INR' && salary.period === 'year') {
    pass('parseSalaryText annualizes a monthly INR card range');
  } else {
    fail(`parseSalaryText returned ${JSON.stringify(salary)}`);
  }

  if (mod.parseSalaryText('Not disclosed') === undefined) {
    pass('parseSalaryText returns undefined for no-salary text');
  } else {
    fail('parseSalaryText should return undefined for non-salary text');
  }

  if (mod.parseSalaryText('₹ 2.4 - 3.6 LPA') === undefined) {
    pass('parseSalaryText returns undefined for decimal LPA notation');
  } else {
    fail('parseSalaryText must NOT parse decimal LPA into a range');
  }

  // parseCard — a minimal job-card fixture (fields the live page carries).
  const cardHtml = `<a target="_blank" rel="noopener noreferrer" data-testid="job-card" class="block rounded-xl" href="/job/bengaluru-bangalore/business-development-manager-bdm-34722169">
    <div class="flex flex-col gap-3">
      <div>
        <h2 class="text-lg font-semibold">Business Development Manager (BDM)</h2>
      </div>
      <span class="text-sm">Bold Fuse</span>
      <span class="text-sm">Bengaluru/Bangalore</span>
      <span class="text-sm">₹1,00,000 - ₹1,49,999</span>
      <span class="text-sm">Work from Office</span>
      <span class="text-sm">Full Time</span>
      <span class="text-sm">Min. 5 years</span>
    </div>
  </a>`;
  const row = mod.parseCard(cardHtml, 'https://apna.co/jobs');
  if (
    row && row.title === 'Business Development Manager (BDM)' && row.company === 'Bold Fuse' &&
    row.location === 'Bengaluru/Bangalore' && row.salary?.min === 1200000 && row.salary?.max === 1799988
  ) {
    pass('parseCard extracts title/company/location/salary from a card fixture');
  } else {
    fail(`parseCard returned ${JSON.stringify(row)}`);
  }
  if (row && row.workplaceType === 'onsite' && row.employmentType === 'full_time') {
    pass('parseCard maps workplace + employment type spans');
  } else {
    fail(`parseCard workplace/employment: ${JSON.stringify({ w: row?.workplaceType, e: row?.employmentType })}`);
  }
  if (row && row.url === 'https://apna.co/job/bengaluru-bangalore/business-development-manager-bdm-34722169') {
    pass('parseCard builds host-locked detail URL');
  } else {
    fail(`parseCard url is ${JSON.stringify(row?.url)}`);
  }
  // listingIdentity is dropped (review feedback): the id is parsed out of the
  // URL and URL dedup already covers it; a separate ats identity is not emitted.
  if (row && row.id === '34722169' && !Object.prototype.hasOwnProperty.call(row, 'listingIdentity')) {
    pass('parseCard keeps the numeric id but no listingIdentity');
  } else {
    fail(`parseCard id/listingIdentity: ${JSON.stringify({ id: row?.id, hasLI: Object.prototype.hasOwnProperty.call(row, 'listingIdentity') })}`);
  }
  // The card carries no description — none may be invented.
  if (row && !Object.prototype.hasOwnProperty.call(row, 'description')) {
    pass('parseCard does not invent a description');
  } else {
    fail('parseCard must not set description from list-page data');
  }

  // parseCard — a card whose work-model span reads only "Hybrid" must still map.
  const hybridCard = `<a data-testid="job-card" href="/job/mumbai/software-engineer-99887766">
    <h2>Software Engineer</h2><span>Acme Corp</span><span>Mumbai</span>
    <span>₹80,000 - ₹1,20,000</span><span>Hybrid</span><span>Full Time</span>
  </a>`;
  const hybridRow = mod.parseCard(hybridCard, 'https://apna.co/jobs');
  if (hybridRow && hybridRow.workplaceType === 'hybrid') {
    pass('parseCard maps a stand-alone "Hybrid" work-model span');
  } else {
    fail(`parseCard hybrid workplace: ${JSON.stringify(hybridRow?.workplaceType)}`);
  }

  // parseCard — a company named like a contract firm must not change the type.
  const contractCompanyCard = `<a data-testid="job-card" href="/job/delhi/operations-manager-55667788">
    <h2>Operations Manager</h2><span>Contract Staffing Ltd</span><span>New Delhi</span>
    <span>₹60,000 - ₹90,000</span><span>Work from Office</span><span>Full Time</span>
  </a>`;
  const contractCompanyRow = mod.parseCard(contractCompanyCard, 'https://apna.co/jobs');
  if (contractCompanyRow && contractCompanyRow.employmentType === 'full_time' && contractCompanyRow.company === 'Contract Staffing Ltd') {
    pass('parseCard reads employment type from its own span, not the company name');
  } else {
    fail(`parseCard employment vs company: ${JSON.stringify({ e: contractCompanyRow?.employmentType, c: contractCompanyRow?.company })}`);
  }

  // parseCard — internal whitespace in the employment span ("Full\nTime") maps.
  const newlineTypeCard = `<a data-testid="job-card" href="/job/mumbai/analyst-44556677">
    <h2>Analyst</h2><span>Acme Corp</span><span>Mumbai</span>
    <span>₹50,000 - ₹80,000</span><span>Work from Office</span><span>Full
Time</span>
  </a>`;
  const newlineTypeRow = mod.parseCard(newlineTypeCard, 'https://apna.co/jobs');
  if (newlineTypeRow && newlineTypeRow.employmentType === 'full_time') {
    pass('parseCard normalizes whitespace inside the employment-type span');
  } else {
    fail(`parseCard whitespace employment: ${JSON.stringify(newlineTypeRow?.employmentType)}`);
  }

  // parseCard — no detail href must yield null.
  if (mod.parseCard('<a data-testid="job-card" href="/jobs">no job link</a>', 'u') === null) {
    pass('parseCard returns null for a card with no detail href');
  } else {
    fail('parseCard should return null when there is no detail href');
  }

  // parseCard — an empty employer must be rejected.
  const emptyCompanyCard = `<a data-testid="job-card" href="/job/mumbai/role-12345678">
    <h2>Some Role</h2><span>  </span><span>Mumbai</span>
  </a>`;
  if (mod.parseCard(emptyCompanyCard, 'u') === null) {
    pass('parseCard rejects a card with an empty employer');
  } else {
    fail('parseCard should return null when the employer is empty');
  }

  // parseJobPostingLd — inline JobPosting JSON-LD fixture (jdp-job-schema id).
  const detailHtml = `<html><script id="jdp-job-schema" type="application/ld+json">{
    "@context":"https://schema.org/","@type":"JobPosting","title":"Business Development Manager (BDM)",
    "description":"<p>Full role description.</p>",
    "hiringOrganization":{"@type":"Organization","name":"Bold Fuse"},
    "jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","streetAddress":"Bangalore, Karnataka, India","addressLocality":"Bengaluru/Bangalore"}},
    "baseSalary":{"@type":"MonetaryAmount","currency":"INR","value":{"@type":"QuantitativeValue","minValue":100000,"maxValue":149999,"unitText":"MONTH"}},
    "url":"https://apna.co/job/bengaluru-bangalore/business-development-manager-bdm-34722169"
  }</script></html>`;
  const ld = mod.parseJobPostingLd(detailHtml);
  if (ld && ld.title === 'Business Development Manager (BDM)' && ld.description.includes('Full role description') && ld.company === 'Bold Fuse' && ld.location.includes('Bangalore') && ld.salary?.min === 1200000) {
    pass('parseJobPostingLd extracts title/description/company/location/salary from JSON-LD fixture');
  } else {
    fail(`parseJobPostingLd returned ${JSON.stringify(ld)}`);
  }

  // parseListingHtml — { rows, rawCount } shape + empty-list tail page behavior.
  const twoCards = cardHtml + cardHtml.replace('34722169', '34722170').replace('Business Development Manager (BDM)', 'Joiner');
  const parsed = mod.parseListingHtml(`<div>${twoCards}</div>`, 'https://apna.co/jobs');
  if (parsed.rows.length === 2 && parsed.rawCount === 2) pass('parseListingHtml parses two cards from one page');
  else fail(`parseListingHtml returned ${JSON.stringify(parsed)}`);

  const emptyParsed = mod.parseListingHtml('<html><body></body></html>', 'https://apna.co/jobs?page=20');
  if (emptyParsed.rows.length === 0 && emptyParsed.rawCount === 0) {
    pass('parseListingHtml returns empty rows/rawCount for an empty tail page');
  } else {
    fail(`parseListingHtml empty returned ${JSON.stringify(emptyParsed)}`);
  }

  // parseListingHtml — markup drift with job-shaped links but no card wrapper must reject.
  let driftRejected = false;
  try {
    mod.parseListingHtml('<a href="/job/mumbai/role-12345678">x</a>', 'https://apna.co/jobs');
  } catch {
    driftRejected = true;
  }
  if (driftRejected) pass('parseListingHtml rejects markup drift (job links, no card wrappers)');
  else fail('parseListingHtml must throw when job links exist but card wrappers are gone');

  // fetch() — offline stub-context contract test.
  // A populated page followed by an empty page: the walk stops at the empty
  // tail, requests /jobs then /jobs?page=2, uses redirect:'error', paces
  // 800 ms between the two pages, and returns the one normalized row.
  const fetchedUrls = [];
  const sleepCalls = [];
  const stubCtx = {
    maxPages: 5,
    fetchText: async (url, opts) => {
      fetchedUrls.push({ url, opts });
      if (url === 'https://apna.co/jobs') return `<div>${cardHtml}</div>`;
      return '<html><body></body></html>';
    },
    sleep: async (ms) => { sleepCalls.push(ms); },
  };
  const fetched = await apna.fetch({}, stubCtx);
  if (fetched.length === 1 && fetched[0].title === 'Business Development Manager (BDM)') {
    pass('fetch() returns the populated page rows and stops at the empty tail');
  } else {
    fail(`fetch() returned ${fetched.length} rows`);
  }
  const reqUrls = fetchedUrls.map((r) => r.url);
  if (reqUrls.length === 2 && reqUrls[0] === 'https://apna.co/jobs' && reqUrls[1] === 'https://apna.co/jobs?page=2') {
    pass('fetch() requests /jobs then /jobs?page=2 and stops at the empty tail');
  } else {
    fail(`fetch() requested ${JSON.stringify(reqUrls)}`);
  }
  if (fetchedUrls.every((r) => r.opts && r.opts.redirect === 'error')) {
    pass('fetch() uses redirect:"error" on every page request');
  } else {
    fail('fetch() must request with redirect:"error"');
  }
  if (sleepCalls.length === 1 && sleepCalls[0] === 800) {
    pass('fetch() paces 800 ms between the populated pages');
  } else {
    fail(`fetch() sleep calls ${JSON.stringify(sleepCalls)}`);
  }

  // fetch() — a page that repeats previously seen jobs must stop the walk.
  const repeatUrls = [];
  const repeatCtx = {
    maxPages: 6,
    fetchText: async (url) => {
      repeatUrls.push(url);
      return `<div>${cardHtml}</div>`; // same card every page
    },
    sleep: async () => {},
  };
  const repeatFetched = await apna.fetch({}, repeatCtx);
  if (repeatFetched.length === 1 && repeatUrls.length === 2) {
    pass('fetch() stops at a page that repeats already-seen jobs');
  } else {
    fail(`fetch() repeat guard: rows=${repeatFetched.length} urls=${repeatUrls.length}`);
  }

  // fetch() — a page where every card fails normalization (e.g. empty-company)
  // must NOT stop the walk; valid jobs on later pages are still reached.
  const rejectedCard = `<a data-testid="job-card" href="/job/mumbai/role-12345678">
    <h2>Some Role</h2><span>  </span><span>Mumbai</span>
  </a>`;
  const rejectedUrls = [];
  const rejectedCtx = {
    maxPages: 5,
    fetchText: async (url) => {
      rejectedUrls.push(url);
      if (url === 'https://apna.co/jobs') return `<div>${cardHtml}</div>`;
      if (url === 'https://apna.co/jobs?page=2') return `<div>${rejectedCard}</div>`;
      return '<html><body></body></html>'; // page 3 empty → natural end
    },
    sleep: async () => {},
  };
  const rejectedFetched = await apna.fetch({}, rejectedCtx);
  if (rejectedFetched.length === 1 && rejectedUrls.length === 3) {
    pass('fetch() keeps walking past a page whose cards all fail normalization');
  } else {
    fail(`fetch() rejected-page walk: rows=${rejectedFetched.length} urls=${rejectedUrls.length}`);
  }

  // fetch() — exhausting the max_pages budget (even below the 50 cap) marks the
  // list truncated with the canonical page-cap signal.
  const truncCardB = cardHtml.replace('34722169', '34722170').replace('Business Development Manager (BDM)', 'Joiner');
  const truncCtx = {
    maxPages: 5,
    fetchText: async (url) => (url === 'https://apna.co/jobs' ? `<div>${cardHtml}</div>` : `<div>${truncCardB}</div>`),
    sleep: async () => {},
  };
  const truncFetched = await apna.fetch({ max_pages: 2 }, truncCtx);
  if (truncFetched.length === 2 && truncFetched.truncated?.reason === 'page-cap') {
    pass('fetch() marks the list truncated when the max_pages budget is exhausted');
  } else {
    fail(`fetch() truncation: rows=${truncFetched.length} truncated=${JSON.stringify(truncFetched.truncated)}`);
  }

  // fetch() — when the context probe budget (ctx.maxPages) ends the walk below
  // the entry's max_pages, results must also be marked truncated.
  const ctxTruncFetched = await apna.fetch({ max_pages: 10 }, { ...truncCtx, maxPages: 2 });
  if (ctxTruncFetched.length === 2 && ctxTruncFetched.truncated?.reason === 'page-cap') {
    pass('fetch() marks results truncated when ctx.maxPages ends the walk');
  } else {
    fail(`fetch() ctx-budget truncation: rows=${ctxTruncFetched.length} truncated=${JSON.stringify(ctxTruncFetched.truncated)}`);
  }

  // fetch() — a fractional ctx.maxPages must be ignored (falls back to the
  // entry budget), so it never skips the truncation marker on a partial page.
  // 1.5 is below the entry budget of 2, which distinguishes the Number.isInteger
  // guard from the ordinary integer page cap.
  const fracTruncFetched = await apna.fetch({ max_pages: 2 }, { ...truncCtx, maxPages: 1.5 });
  if (fracTruncFetched.length === 2 && fracTruncFetched.truncated?.reason === 'page-cap') {
    pass('fetch() ignores a fractional ctx.maxPages and still marks truncation');
  } else {
    fail(`fetch() fractional ctx.maxPages: rows=${fracTruncFetched.length} truncated=${JSON.stringify(fracTruncFetched.truncated)}`);
  }

  // fetch() — a listing page with job-shaped links but no cards must reject.
  let malformedRejected = false;
  try {
    await apna.fetch({}, {
      maxPages: 2,
      fetchText: async () => '<a href="/job/mumbai/role-12345678">x</a>',
      sleep: async () => {},
    });
  } catch {
    malformedRejected = true;
  }
  if (malformedRejected) {
    pass('fetch() rejects markup drift instead of returning zero jobs');
  } else {
    fail('fetch() must reject markup drift instead of silently returning zero jobs');
  }
} catch (e) {
  fail(`apna provider import or assertion crashed: ${e?.stack || e}`);
}
