// tests/providers/rippling.test.mjs — direct provider-contract tests.
//
// Rippling's board API is a same-origin, paginated
// `ats.rippling.com/api/v2/board/<slug>/jobs?page=&pageSize=` envelope
// (`{ items, page, pageSize, totalItems, totalPages }`) — see the header
// comment in providers/rippling.mjs for the full shape.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { BROWSER_LIKE_USER_AGENT } from '../../user-agent.mjs';

console.log('\nProvider — rippling');

try {
  const ripplingModule = await import(pathToFileURL(join(ROOT, 'providers/rippling.mjs')).href);
  const rippling = ripplingModule.default;
  const { parseRipplingPage } = ripplingModule;

  if (rippling.id === 'rippling') pass('rippling.id is "rippling"');
  else fail(`rippling.id is ${JSON.stringify(rippling.id)}`);

  // detect(): ats.rippling.com/<slug>/jobs → page-0 board API URL.
  const hit = rippling.detect({ name: 'Acme', careers_url: 'https://ats.rippling.com/acme-corp/jobs' });
  if (hit && hit.url === 'https://ats.rippling.com/api/v2/board/acme-corp/jobs?page=0&pageSize=1000') {
    pass('rippling.detect() resolves ats.rippling.com/<slug>/jobs → v2 board API URL');
  } else {
    fail(`rippling.detect() returned ${JSON.stringify(hit)}`);
  }

  // A locale and/or /embed/ before the slug: the same board (the shape employers embed).
  for (const url of ['https://ats.rippling.com/en-GB/acme-corp/jobs', 'https://ats.rippling.com/embed/acme-corp/jobs',
    'https://ats.rippling.com/en-GB/embed/acme-corp/jobs']) {
    const located = rippling.detect({ name: 'Acme', careers_url: url });
    if (located && located.url === 'https://ats.rippling.com/api/v2/board/acme-corp/jobs?page=0&pageSize=1000') {
      pass(`rippling.detect() reads past the locale/embed in ${url}`);
    } else {
      fail(`rippling.detect(${url}) returned ${JSON.stringify(located)}`);
    }
  }
  // Paths on the host that are not boards.
  for (const url of ['https://ats.rippling.com/cdn-cgi/challenge-platform/scripts/jsd/main.js',
    'https://ats.rippling.com/api/v2/board/acme/jobs', 'https://ats.rippling.com/en-GB/embed']) {
    if (rippling.detect({ name: 'X', careers_url: url }) === null) pass(`rippling.detect() claims no board in ${url}`);
    else fail(`rippling.detect(${url}) should return null`);
  }

  // detect() also works when careers_url is just /<slug> (no /jobs suffix).
  const hitNoJobs = rippling.detect({ name: 'X', careers_url: 'https://ats.rippling.com/acme-corp' });
  if (hitNoJobs && hitNoJobs.url === 'https://ats.rippling.com/api/v2/board/acme-corp/jobs?page=0&pageSize=1000') {
    pass('rippling.detect() derives the slug from the first path segment (no /jobs needed)');
  } else {
    fail(`rippling.detect() no-/jobs returned ${JSON.stringify(hitNoJobs)}`);
  }

  if (rippling.detect({ name: 'X', careers_url: 'https://example.com/acme/jobs' }) === null) {
    pass('rippling.detect() returns null for non-rippling hosts');
  } else {
    fail('rippling.detect() should return null for non-rippling hosts');
  }

  // careers_url with non-string value → detect() returns null without crashing.
  if (rippling.detect({ name: 'X', careers_url: null }) === null && rippling.detect({ name: 'X', careers_url: 7 }) === null) {
    pass('rippling.detect() returns null for non-string careers_url (null and 7)');
  } else {
    fail('rippling.detect() should treat non-string careers_url as missing');
  }

  // SSRF/format: non-https, empty path (no slug), and host-spoof in the path.
  if (rippling.detect({ name: 'X', careers_url: 'http://ats.rippling.com/acme/jobs' }) === null
      && rippling.detect({ name: 'X', careers_url: 'https://ats.rippling.com/' }) === null
      && rippling.detect({ name: 'X', careers_url: 'https://evil.example/ats.rippling.com/acme/jobs' }) === null) {
    pass('rippling.detect() rejects non-https, empty-path, and path-spoofed URLs');
  } else {
    fail('rippling.detect() must reject non-https / empty-path / path-spoofed URLs');
  }

  // Slug safety: a first segment that is not a clean token (space, dot, hyphen-edged) is rejected.
  if (rippling.detect({ name: 'X', careers_url: 'https://ats.rippling.com/a%20b/jobs' }) === null
      && rippling.detect({ name: 'X', careers_url: 'https://ats.rippling.com/acme.corp/jobs' }) === null
      && rippling.detect({ name: 'X', careers_url: 'https://ats.rippling.com/-acme/jobs' }) === null) {
    pass('rippling.detect() rejects unsafe slugs (space, dot, leading hyphen)');
  } else {
    fail('rippling.detect() must reject unsafe slugs');
  }

  // Internal hyphens are valid.
  if (rippling.detect({ name: 'X', careers_url: 'https://ats.rippling.com/just-appraised-jobs/jobs' })?.url
      === 'https://ats.rippling.com/api/v2/board/just-appraised-jobs/jobs?page=0&pageSize=1000') {
    pass('rippling.detect() accepts slugs with internal hyphens');
  } else {
    fail('rippling.detect() should accept internal hyphens in the slug');
  }

  // parseRipplingPage — deterministic sample (one page's `items[]`).
  const sample = {
    page: 0, pageSize: 1000, totalItems: 4, totalPages: 1,
    items: [
      { id: '1', name: 'Account Executive', url: 'https://ats.rippling.com/acme/jobs/uuid-1', department: { name: 'Sales' }, locations: [{ name: 'Remote (United States)' }] },
      { id: '2', name: '  ML Engineer  ', url: '  https://ats.rippling.com/acme/jobs/uuid-2  ', locations: [{ name: 'Berlin, Germany' }, { name: 'Hamburg, Germany' }] },
      { id: '3', name: 'No Loc Role', url: 'https://ats.rippling.com/acme/jobs/uuid-3', locations: [] },
      { id: '4', name: 'Missing Locations', url: 'https://ats.rippling.com/acme/jobs/uuid-4' },
      { id: '5', name: '', url: 'https://ats.rippling.com/acme/jobs/uuid-5' },   // drop: empty name
      { id: '6', name: 'No URL Role' },                                          // drop: no url
      { id: '7', name: 'Insecure', url: 'http://ats.rippling.com/acme/jobs/uuid-7' }, // drop: non-https
    ],
  };
  const { jobs, rawCount } = parseRipplingPage(sample, 'Acme');

  if (rawCount === 7) pass('parseRipplingPage reports the source\'s raw item count (before row filtering)');
  else fail(`parseRipplingPage rawCount = ${rawCount} (expected 7)`);

  if (jobs.length === 4) pass('parseRipplingPage keeps 4 valid postings (drops empty-name / no-url / non-https)');
  else fail(`parseRipplingPage returned ${jobs.length} postings (expected 4)`);

  if (jobs[0] && Object.keys(jobs[0]).sort().join(',') === 'company,location,title,url') {
    pass('parseRipplingPage returns the normalized { title, url, company, location } shape');
  } else {
    fail(`parseRipplingPage row 0 keys = ${JSON.stringify(jobs[0] && Object.keys(jobs[0]))}`);
  }

  if (jobs[0]?.title === 'Account Executive'
      && jobs[0]?.url === 'https://ats.rippling.com/acme/jobs/uuid-1'
      && jobs[0]?.company === 'Acme'
      && jobs[0]?.location === 'Remote (United States)') {
    pass('parseRipplingPage maps name→title, url, company from entry name, locations[0].name→location');
  } else {
    fail(`parseRipplingPage row 0 = ${JSON.stringify(jobs[0])}`);
  }

  if (jobs[1]?.title === 'ML Engineer' && jobs[1]?.url === 'https://ats.rippling.com/acme/jobs/uuid-2'
      && jobs[1]?.location === 'Berlin, Germany · Hamburg, Germany') {
    pass('parseRipplingPage trims whitespace from name/url and joins multiple locations with " · "');
  } else {
    fail(`parseRipplingPage row 1 = ${JSON.stringify(jobs[1])}`);
  }

  if (jobs[2]?.location === '' && jobs[3]?.location === '') {
    pass('parseRipplingPage yields "" location for an empty or missing locations array');
  } else {
    fail(`parseRipplingPage loc fallbacks = ${JSON.stringify({ empty: jobs[2]?.location, missing: jobs[3]?.location })}`);
  }

  // Regression: the per-item url is host-locked to ats.rippling.com — an external
  // https URL is dropped, a valid ats.rippling.com posting URL is kept.
  const hostLocked = parseRipplingPage(
    { items: [
      { name: 'External Host', url: 'https://evil.example/acme/jobs/uuid-x' },
      { name: 'Valid Host', url: 'https://ats.rippling.com/acme/jobs/uuid-9' },
    ] },
    'Acme',
  );
  if (hostLocked.jobs.length === 1 && hostLocked.jobs[0]?.title === 'Valid Host'
      && hostLocked.jobs[0]?.url === 'https://ats.rippling.com/acme/jobs/uuid-9') {
    pass('parseRipplingPage host-locks the posting url to ats.rippling.com (drops external https URLs)');
  } else {
    fail(`parseRipplingPage host-lock = ${JSON.stringify(hostLocked)}`);
  }

  // Empty-vs-broken split (ADDING_A_PROVIDER.md §2): a present-and-empty
  // `items: []` is a genuinely empty board → no throw, rawCount 0.
  const emptyBoard = parseRipplingPage({ items: [], page: 0, pageSize: 1000, totalItems: 0, totalPages: 0 }, 'X');
  if (emptyBoard.jobs.length === 0 && emptyBoard.rawCount === 0) {
    pass('parseRipplingPage returns [] for a present-and-empty items[] (genuinely empty board)');
  } else {
    fail(`parseRipplingPage empty-board handling = ${JSON.stringify(emptyBoard)}`);
  }

  // An envelope that isn't the documented shape (`items` absent/wrong-typed, or
  // a bare non-object body) throws a descriptive error instead of silently
  // reading as "0 jobs forever".
  for (const bad of [{}, { items: null }, { items: 'nope' }, null, 'not json', 42]) {
    let threw = false;
    try { parseRipplingPage(bad, 'X'); } catch (e) { threw = /unexpected response/.test(e.message); }
    if (!threw) fail(`parseRipplingPage should throw a descriptive error for ${JSON.stringify(bad)}`);
  }
  pass('parseRipplingPage throws a descriptive error for a non-{items[]} envelope');

  // fetch(): requests the derived board API URL (page 0) and passes the SSRF guard.
  let capturedUrl = null;
  let capturedOpts = null;
  let fetchCalls = 0;
  const fetched = await rippling.fetch(
    { name: 'Acme', careers_url: 'https://ats.rippling.com/acme-corp/jobs' },
    { fetchJson: async (url, opts) => { fetchCalls++; capturedUrl = url; capturedOpts = opts; return sample; } },
  );

  if (capturedUrl === 'https://ats.rippling.com/api/v2/board/acme-corp/jobs?page=0&pageSize=1000') {
    pass('rippling.fetch() requests the derived board API URL');
  } else {
    fail(`rippling.fetch() requested ${JSON.stringify(capturedUrl)}`);
  }

  if (capturedOpts && capturedOpts.redirect === 'error') {
    pass('rippling.fetch() passes redirect:"error" to fetchJson (SSRF guard)');
  } else {
    fail(`rippling.fetch() should pass redirect:"error", got: ${JSON.stringify(capturedOpts)}`);
  }

  const sentHeaders = new Headers(capturedOpts?.headers);
  if (sentHeaders.get('user-agent') === BROWSER_LIKE_USER_AGENT
      && sentHeaders.get('accept') === 'application/json'
      && sentHeaders.get('accept-language') === 'en-US,en;q=0.9'
      && sentHeaders.get('referer') === 'https://ats.rippling.com/acme-corp/jobs'
      && !sentHeaders.has('origin')) {
    pass('rippling.fetch() sends the browser-like headers with the board page as referer and no origin');
  } else {
    fail(`rippling.fetch() headers = ${JSON.stringify([...sentHeaders])}`);
  }

  if (fetched.length === 4 && fetched[0]?.company === 'Acme') {
    pass('rippling.fetch() returns normalized jobs with company from entry name');
  } else {
    fail(`rippling.fetch() returned ${fetched.length} jobs, row 0 = ${JSON.stringify(fetched[0])}`);
  }

  // A short first page (rawCount < PAGE_SIZE) is the natural end — exactly one request.
  if (fetchCalls === 1) pass('rippling.fetch() stops after one request when the first page is short (natural end)');
  else fail(`rippling.fetch() made ${fetchCalls} requests for a short single page`);

  // fetch(): a non-rippling careers_url cannot derive an endpoint → throws,
  // and never even reaches fetchJson (not just "returns null/[]").
  let badEntryThrew = false;
  let badEntryFetchCalled = false;
  try {
    await rippling.fetch(
      { name: 'X', careers_url: 'https://example.com/careers' },
      { fetchJson: async () => { badEntryFetchCalled = true; return { items: [] }; } },
    );
  } catch (e) {
    badEntryThrew = /cannot derive API URL/.test(e.message);
  }
  if (badEntryThrew && !badEntryFetchCalled) {
    pass('rippling.fetch() throws (without calling fetchJson) when the careers_url is not an ats.rippling.com host');
  } else {
    fail(`rippling.fetch() bad-entry handling: threw=${badEntryThrew}, fetchJson called=${badEntryFetchCalled}`);
  }

  // Pagination: a board bigger than one page walks page 0, 1, 2, ... and stops
  // on the natural short-page end, even though `totalPages` alone would have
  // stopped it earlier or later — the walk's own short page is the proof.
  const bigEntry = { name: 'BigCo', careers_url: 'https://ats.rippling.com/bigco/jobs' };
  const pageOf = (n, count) => ({
    page: n, pageSize: 1000, totalItems: 2000, totalPages: 2,
    items: Array.from({ length: count }, (_, i) => ({
      id: `${n}-${i}`, name: `Role ${n}-${i}`, url: `https://ats.rippling.com/bigco/jobs/${n}-${i}`, locations: [],
    })),
  });
  let bigPages = 0;
  const bigJobs = await rippling.fetch(bigEntry, {
    sleep: async () => {},
    fetchJson: async () => {
      bigPages++;
      return bigPages === 1 ? pageOf(0, 1000) : pageOf(1, 500); // page 0 full, page 1 short → natural end
    },
  });
  if (bigPages === 2 && bigJobs.length === 1500) {
    pass(`rippling.fetch() paginates past page 0 and stops on the natural short-page end (${bigPages} pages, ${bigJobs.length} jobs)`);
  } else {
    fail(`rippling.fetch() pagination: ${bigPages} pages, ${bigJobs.length} jobs (expected 2 pages, 1500 jobs)`);
  }

  // Regression: a short final page that happens to land exactly on the last
  // ALLOWED page (max_pages reached and short) must still read as a natural
  // end, not as the ceiling having truncated a healthy board.
  let lastPageShortPages = 0;
  const { result: lastPageShortJobs, errors: lastPageShortErrors } = await captureConsoleErrors(() => rippling.fetch(
    { ...bigEntry, max_pages: 2 },
    {
      sleep: async () => {},
      fetchJson: async () => {
        lastPageShortPages++;
        return lastPageShortPages === 1 ? pageOf(0, 1000) : pageOf(1, 300); // page 1 IS the last allowed page, and short
      },
    },
  ));
  if (lastPageShortPages === 2 && lastPageShortJobs.length === 1300) {
    pass(`rippling.fetch() stops on a short page that is also the last allowed page (${lastPageShortPages} pages, ${lastPageShortJobs.length} jobs)`);
  } else {
    fail(`rippling.fetch() last-page-short handling: ${lastPageShortPages} pages, ${lastPageShortJobs.length} jobs (expected 2 pages, 1300 jobs)`);
  }
  if (!lastPageShortErrors.some((e) => /raise max_pages/.test(e))) {
    pass('rippling.fetch() does not warn "raise max_pages" when the last allowed page is short (natural end, not a cap stop)');
  } else {
    fail(`rippling.fetch() should not warn "raise max_pages" for a short last-allowed page, got: ${JSON.stringify(lastPageShortErrors)}`);
  }

  // DEFAULT_MAX_PAGES (10) stops an ever-full board even when the source
  // never reports a short page — and warns, since this IS a healthy board
  // truncated by the ceiling.
  let hugePages = 0;
  const { result: hugeJobs, errors: hugeErrors } = await captureConsoleErrors(() => rippling.fetch(bigEntry, {
    sleep: async () => {},
    fetchJson: async () => {
      hugePages++;
      if (hugePages > 15) throw new Error('rippling paginated past any sane bound');
      return pageOf(hugePages, 1000); // always full
    },
  }));
  if (hugePages === 10 && hugeJobs.length === 10_000) {
    pass(`rippling.fetch() clamps pagination at its own DEFAULT_MAX_PAGES for an always-full board (${hugePages} pages)`);
  } else {
    fail(`rippling.fetch() made ${hugePages} requests, ${hugeJobs.length} jobs (expected DEFAULT_MAX_PAGES=10 pages, 10,000 jobs)`);
  }
  if (hugeErrors.some((e) => /raise max_pages/.test(e))) {
    pass('rippling.fetch() warns to raise max_pages when the ceiling truncated a healthy (always-full) board');
  } else {
    fail(`rippling.fetch() should warn "raise max_pages" on a real cap stop, got: ${JSON.stringify(hugeErrors)}`);
  }
  if (hugeJobs.ripplingTruncated === true) pass('rippling.fetch() tags a cap-truncated board ripplingTruncated');
  else fail(`rippling cap-truncated board should carry ripplingTruncated, got ${hugeJobs.ripplingTruncated}`);

  // An explicit max_pages override stops the walk earlier than the default,
  // capped at the provider's own hard ceiling.
  let overridePages = 0;
  await rippling.fetch({ ...bigEntry, max_pages: 2 }, {
    sleep: async () => {},
    fetchJson: async () => { overridePages++; return pageOf(overridePages, 1000); },
  });
  if (overridePages === 2) pass('rippling.fetch() honors an entry.max_pages override');
  else fail(`rippling.fetch() made ${overridePages} requests despite max_pages: 2`);

  // ctx.maxPages (the portal health probe passes 1) caps pagination
  // independently of max_pages, and every list request still carries redirect:'error'.
  let probePages = 0;
  let probeOpts = null;
  await rippling.fetch(bigEntry, {
    maxPages: 1,
    fetchJson: async (_url, opts) => { probePages++; probeOpts = opts; return pageOf(0, 1000); },
  });
  if (probePages === 1) pass('rippling.fetch() honors ctx.maxPages as a health-probe cap (exactly one list request)');
  else fail(`rippling.fetch() made ${probePages} requests despite ctx.maxPages=1`);
  if (probeOpts?.redirect === 'error') pass('rippling.fetch() probe request still passes redirect:"error"');
  else fail(`rippling.fetch() probe request redirect = ${JSON.stringify(probeOpts?.redirect)}`);

  // max_pages: 1 on the entry: the probe's one page is also the entry's last.
  // It is still a probe, so nothing warns and the board is not tagged (#7180).
  const { result: probedAtCap, errors: probeAtCapErrors } = await captureConsoleErrors(() => rippling.fetch({ ...bigEntry, max_pages: 1 }, {
    maxPages: 1,
    fetchJson: async () => pageOf(0, 1000),
  }));
  if (!probeAtCapErrors.some((e) => /raise max_pages/.test(e)) && probedAtCap.ripplingTruncated === undefined) {
    pass('rippling.fetch() warns nothing and tags nothing for a probe on a max_pages: 1 entry');
  } else {
    fail(`rippling.fetch() probe at max_pages: 1: ripplingTruncated=${probedAtCap.ripplingTruncated}, errors ${JSON.stringify(probeAtCapErrors)}`);
  }
  const { result: scannedAtCap, errors: scanAtCapErrors } = await captureConsoleErrors(() => rippling.fetch({ ...bigEntry, max_pages: 1 }, {
    sleep: async () => {},
    fetchJson: async () => pageOf(0, 1000),
  }));
  if (scanAtCapErrors.some((e) => /raise max_pages/.test(e)) && scannedAtCap.ripplingTruncated === true) {
    pass('rippling.fetch() still warns and tags a real scan of a max_pages: 1 entry');
  } else {
    fail(`rippling.fetch() scan at max_pages: 1: ripplingTruncated=${scannedAtCap.ripplingTruncated}, errors ${JSON.stringify(scanAtCapErrors)}`);
  }

  // A ctx.fetch* rejection while ctx.maxPages is set (a probe) propagates
  // UNWRAPPED — verify-portals identifies ProbePageBudgetReached by instanceof,
  // so it must not be caught/swallowed/rewrapped here.
  class FakeProbeBudget extends Error {}
  let probeRejectionSame = false;
  try {
    await rippling.fetch(bigEntry, {
      maxPages: 1,
      fetchJson: async () => { throw new FakeProbeBudget('probe budget reached'); },
    });
  } catch (e) {
    probeRejectionSame = e instanceof FakeProbeBudget;
  }
  if (probeRejectionSame) pass('rippling.fetch() propagates a ctx.fetch* rejection unwrapped while ctx.maxPages is set');
  else fail('rippling.fetch() must not swallow/rewrap a rejection while probing');

  // Pagination + a later page's transient failure (retries exhausted): keeps
  // the pages already collected and does not throw — the board is alive
  // (page 0 proved it) — and must NOT fire the "raise max_pages" warning,
  // since a fetch-error stop means the board broke, not that the ceiling
  // truncated a healthy one.
  let laterFailPages = 0;
  const { result: laterFail, errors: laterFailErrors } = await captureConsoleErrors(() => rippling.fetch(bigEntry, {
    sleep: async () => {},
    fetchJson: async () => {
      laterFailPages++;
      if (laterFailPages === 1) return pageOf(0, 1000); // full page → walk continues
      throw new Error('page 1 blew up');
    },
  }));
  if (laterFail.length === 1000) {
    pass('rippling.fetch() keeps earlier pages and truncates gracefully when a LATER page fails after exhausting retries');
  } else {
    fail(`rippling.fetch() later-page failure handling returned ${laterFail.length} jobs (expected 1000)`);
  }
  if (!laterFailErrors.some((e) => /raise max_pages/.test(e))) {
    pass('rippling.fetch() does not warn "raise max_pages" on a fetch-error stop');
  } else {
    fail(`rippling.fetch() should not warn "raise max_pages" on a fetch-error stop, got: ${JSON.stringify(laterFailErrors)}`);
  }
  if (laterFail.ripplingTruncated === true) {
    pass('rippling.fetch() tags a fetch-error stop ripplingTruncated');
  } else {
    fail(`rippling fetch-error stop should carry ripplingTruncated, got ${laterFail.ripplingTruncated}`);
  }

  // listingIdentity (#6908): the posting id the payload already carries
  // becomes the strong ATS-native identity, next to the board slug.
  {
    const { ripplingListingIdentity } = ripplingModule;
    const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const postingId = '4f9a2c1e-7b3d-4e8a-9c6f-1a2b3c4d5e6f';
    const fetchItems = (slug, items) => rippling.fetch(
      { name: 'Acme', careers_url: `https://ats.rippling.com/${slug}/jobs` },
      { fetchJson: async () => ({ page: 0, pageSize: 1000, totalItems: items.length, totalPages: 1, items }) },
    );
    const item = (id, slug = 'acme-corp') => ({ id, name: 'Staff Engineer', url: `https://ats.rippling.com/${slug}/jobs/${id}`, locations: [] });

    const [row] = await fetchItems('acme-corp', [item(postingId)]);
    const identity = row?.listingIdentity;
    if (identity?.ats_provider === 'rippling' && identity?.board_slug === 'acme-corp' && identity?.posting_id === postingId
        && Object.keys(identity).length === 3) {
      pass('rippling.fetch() returns the rippling/<slug>/<posting id> listingIdentity');
    } else {
      fail(`rippling identity = ${JSON.stringify(identity)}`);
    }

    // The same posting reached through a second URL (an employer's branded
    // careers page linking it, or the posting URL with tracking query
    // parameters) is one listing, not two. URL dedup alone cannot join these.
    const branded = { ...row, url: `https://careers.acme.example/jobs/${postingId}?source=linkedin` };
    const seen = new Set();
    markOfferSeen(row, seen);
    if (isOfferSeen(branded, seen)) {
      pass('the same Rippling posting under another URL is already seen (one row, not two)');
    } else {
      fail('Rippling posting under another URL was not recognised as the same posting');
    }

    const [otherBoard] = await fetchItems('other-co', [item(postingId, 'other-co')]);
    if (listingIdentityToken(otherBoard) && listingIdentityToken(otherBoard) !== listingIdentityToken(row) && !isOfferSeen(otherBoard, seen)) {
      pass('the same Rippling posting id on another board is a different listing');
    } else {
      fail(`other-board token = ${listingIdentityToken(otherBoard)}`);
    }

    // A row the provider keeps but whose id cannot be a posting key gets no identity.
    const [numeric, padded, missing] = await fetchItems('acme-corp', [
      { ...item('n'), id: 42 },
      { ...item('p'), id: ` ${postingId} ` },
      { ...item('m'), id: undefined },
    ]);
    if (numeric && padded && missing && !('listingIdentity' in numeric) && !('listingIdentity' in padded) && !('listingIdentity' in missing)) {
      pass('a numeric, padded or missing Rippling id keeps the row but leaves listingIdentity off');
    } else {
      fail(`no-identity rows = ${JSON.stringify([numeric, padded, missing])}`);
    }

    if (ripplingListingIdentity('acme-corp', postingId)?.posting_id === postingId
        && ripplingListingIdentity('acme-corp', '') === undefined
        && ripplingListingIdentity('acme-corp', 'a\u0007b') === undefined
        && ripplingListingIdentity('acme-corp', 7) === undefined
        && ripplingListingIdentity('', postingId) === undefined
        && ripplingListingIdentity(undefined, postingId) === undefined) {
      pass('ripplingListingIdentity() accepts only a clean slug and a clean string id');
    } else {
      fail('ripplingListingIdentity() accepted an id or slug that cannot form a strong identity');
    }
  }

  // Fanned-out location rows and country folding (live Rippling board shape):
  // Rippling emits one items[] row per location sharing the same posting id/url,
  // and puts the country in `country` while `name` is often just "New York, NY"
  // or "Remote, US".
  {
    const sharedUrl = 'https://ats.rippling.com/rippling/jobs/51ec1407-4563-4927-8b39-ee89d589dc7c';
    const fanned = parseRipplingPage({
      items: [
        { id: '51ec1407', name: 'Engineering Manager, HRIS Flow Platform', url: sharedUrl, locations: [{ name: 'New York, NY', country: 'United States', workplaceType: 'ON_SITE' }] },
        { id: '51ec1407', name: 'Engineering Manager, HRIS Flow Platform', url: sharedUrl, locations: [{ name: 'Toronto, Canada', country: 'Canada', workplaceType: 'ON_SITE' }] },
        { id: '51ec1407', name: 'Engineering Manager, HRIS Flow Platform', url: sharedUrl, locations: [{ name: 'Remote (United States)', country: 'United States', workplaceType: 'REMOTE' }] },
        { id: '51ec1407', name: 'Engineering Manager, HRIS Flow Platform', url: sharedUrl, locations: [{ name: 'new york, ny', country: 'United States', workplaceType: 'ON_SITE' }] },
        { id: 'ad23b635', name: 'Claims Lead', url: 'https://ats.rippling.com/rippling/jobs/ad23b635', locations: [{ name: 'Remote, US', country: 'United States', workplaceType: 'REMOTE' }] },
        { id: 'remote-uk', name: 'Payroll Engineer', url: 'https://ats.rippling.com/rippling/jobs/remote-uk', locations: [{ name: 'London, United Kingdom', country: 'United Kingdom', workplaceType: 'REMOTE' }] },
      ],
    }, 'Rippling', 'rippling');

    if (fanned.rawCount === 6 && fanned.jobs.length === 3) {
      pass('parseRipplingPage folds fanned-out sibling items sharing a posting URL while keeping rawCount exact');
    } else {
      fail(`parseRipplingPage fanned-out counts = rawCount:${fanned.rawCount}, jobs:${fanned.jobs.length} (expected 6 and 3)`);
    }

    if (fanned.jobs[0]?.location === 'New York, NY, United States · Toronto, Canada · Remote (United States)'
        && fanned.jobs[0]?.listingIdentity?.posting_id === '51ec1407') {
      pass('parseRipplingPage joins distinct sibling locations in order and appends missing country names without duplicating existing ones');
    } else {
      fail(`parseRipplingPage folded row 0 = ${JSON.stringify(fanned.jobs[0])}`);
    }

    if (fanned.jobs[1]?.location === 'Remote, US, United States'
        && fanned.jobs[2]?.location === 'London, United Kingdom, Remote') {
      pass('parseRipplingPage appends full country to ISO-abbreviated names and marks REMOTE workplaceType when absent from name');
    } else {
      fail(`parseRipplingPage country/remote rows = ${JSON.stringify([fanned.jobs[1]?.location, fanned.jobs[2]?.location])}`);
    }

    // Cross-page sibling folding: when a posting's fanned-out rows straddle a
    // page boundary, fetch() folds them into one Job rather than emitting two.
    const crossUrl = 'https://ats.rippling.com/bigco/jobs/straddle-uuid';
    let straddlePage = 0;
    const straddleJobs = await rippling.fetch(bigEntry, {
      sleep: async () => {},
      fetchJson: async () => {
        straddlePage++;
        if (straddlePage === 1) {
          const p0 = pageOf(0, 999);
          p0.items.push({ id: 'straddle-uuid', name: 'Staff Engineer', url: crossUrl, locations: [{ name: 'Seattle, WA', country: 'United States' }] });
          return p0;
        }
        return {
          page: 1, pageSize: 1000, totalItems: 1001, totalPages: 2,
          items: [{ id: 'straddle-uuid', name: 'Staff Engineer', url: crossUrl, locations: [{ name: 'Toronto, Canada', country: 'Canada' }] }],
        };
      },
    });
    const straddled = straddleJobs.filter((j) => j.url === crossUrl);
    if (straddleJobs.length === 1000 && straddled.length === 1
        && straddled[0].location === 'Seattle, WA, United States · Toronto, Canada') {
      pass('rippling.fetch() folds fanned-out sibling rows across page boundaries');
    } else {
      fail(`rippling.fetch() cross-page fold: total=${straddleJobs.length}, straddled=${JSON.stringify(straddled)}`);
    }
  }


  // work model -> workplaceType (#10695)
  {
    const { buildWorkplaceFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
    const knownOnly = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
    const jobUrl = (id) => `https://ats.rippling.com/acme/jobs/${id}`;
    const { jobs: wJobs } = parseRipplingPage({
      items: [
        { id: 'w1', name: 'Site Role', url: jobUrl('w1'), locations: [{ name: 'Austin, TX', country: 'United States', workplaceType: 'ON_SITE' }] },
        { id: 'w2', name: 'Remote Role', url: jobUrl('w2'), locations: [{ name: 'Austin, TX', country: 'United States', workplaceType: 'REMOTE' }] },
        { id: 'w3', name: 'Hybrid Role', url: jobUrl('w3'), locations: [{ name: 'Austin, TX', country: 'United States', workplaceType: 'HYBRID' }] },
        { id: 'w4', name: 'Two Site Places', url: jobUrl('w4'), locations: [
          { name: 'Austin, TX', country: 'United States', workplaceType: 'ON_SITE' },
          { name: 'Denver, CO', country: 'United States', workplaceType: 'ON_SITE' },
        ] },
        { id: 'w5', name: 'Mixed Places', url: jobUrl('w5'), locations: [
          { name: 'Austin, TX', country: 'United States', workplaceType: 'ON_SITE' },
          { name: 'Remote (United States)', country: 'United States', workplaceType: 'REMOTE' },
        ] },
        { id: 'w6', name: 'Unstated Role', url: jobUrl('w6'), locations: [{ name: 'Austin, TX', country: 'United States' }] },
        // fanned-out sibling rows for one posting URL with the same model
        { id: 'w7', name: 'Folded Remote Role', url: jobUrl('w7'), locations: [{ name: 'Austin, TX', country: 'United States', workplaceType: 'REMOTE' }] },
        { id: 'w8', name: 'Folded Remote Role', url: jobUrl('w7'), locations: [{ name: 'Denver, CO', country: 'United States', workplaceType: 'REMOTE' }] },
      ],
    }, 'Acme', 'acme');
    const byTitle = Object.fromEntries(wJobs.map((j) => [j.title, j]));

    if (byTitle['Site Role']?.workplaceType === 'onsite'
        && byTitle['Remote Role']?.workplaceType === 'remote'
        && byTitle['Hybrid Role']?.workplaceType === 'hybrid'
        && byTitle['Two Site Places']?.workplaceType === 'onsite'
        && byTitle['Folded Remote Role']?.workplaceType === 'remote') {
      pass('parseRipplingPage maps location workplaceType ON_SITE / REMOTE / HYBRID to workplaceType');
    } else {
      fail(`rippling workplaceType = ${JSON.stringify(wJobs.map((j) => [j.title, j.workplaceType]))}`);
    }

    if (!('workplaceType' in byTitle['Mixed Places'])
        && !('workplaceType' in byTitle['Unstated Role'])) {
      pass('parseRipplingPage leaves workplaceType unset when locations differ or state none');
    } else {
      fail(`mixed/unstated rippling rows = ${JSON.stringify([byTitle['Mixed Places'], byTitle['Unstated Role']])}`);
    }

    if (byTitle['Remote Role']?.location === 'Austin, TX, United States, Remote'
        && byTitle['Site Role']?.location === 'Austin, TX, United States'
        && byTitle['Hybrid Role']?.location === 'Austin, TX, United States') {
      pass('parseRipplingPage keeps the location text as before');
    } else {
      fail(`rippling locations = ${JSON.stringify(wJobs.map((j) => j.location))}`);
    }

    if (remoteOnly(byTitle['Site Role'].workplaceType) === false
        && remoteOnly(byTitle['Remote Role'].workplaceType) === true
        && knownOnly(byTitle['Remote Role'].workplaceType) === true
        && knownOnly(byTitle['Site Role'].workplaceType) === false
        && knownOnly(byTitle['Unstated Role'].workplaceType) === false) {
      pass('rippling workplaceType feeds workplace_filter (remote-only rejects ON_SITE, strict keeps REMOTE)');
    } else {
      fail('rippling workplace_filter outcomes wrong');
    }
  }

} catch (e) {
  fail(`rippling provider tests crashed: ${e.message}`);
}
