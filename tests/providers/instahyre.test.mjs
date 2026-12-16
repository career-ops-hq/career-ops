// tests/providers/instahyre.test.mjs
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — instahyre');

try {
  const instahyreModule = await import(pathToFileURL(join(ROOT, 'providers/instahyre.mjs')).href);
  const instahyre = instahyreModule.default;
  const { normalizeInstahyreJob } = instahyreModule;

  if (instahyre.id === 'instahyre') pass('instahyre.id is "instahyre"');
  else fail(`instahyre.id is ${JSON.stringify(instahyre.id)}`);

  // detect(): positive cases.
  const detectOk = [
    instahyre.detect({ careers_url: 'https://www.instahyre.com/jobs/' }),
    instahyre.detect({ careers_url: 'https://www.instahyre.com' }),
    instahyre.detect({ api: 'https://instahyre.com/api/v1/job_search' }),
    instahyre.detect({ careers_url: 'https://www.instahyre.com/job-509281-engineering-manager-at-highlevel-work-from-home/' }),
  ];
  if (detectOk.every((d) => d && d.url === 'https://www.instahyre.com/api/v1/job_search')) {
    pass('instahyre.detect() claims https instahyre.com / www.instahyre.com URLs (careers_url or api)');
  } else {
    fail(`instahyre.detect() positives = ${JSON.stringify(detectOk)}`);
  }

  // detect(): negative cases — never throws, always null.
  const detectNo = [
    instahyre.detect({ careers_url: 'http://www.instahyre.com/jobs/' }),
    instahyre.detect({ careers_url: 'https://evil.example/jobs/' }),
    instahyre.detect({ careers_url: 'https://www.instahyre.com.evil.example/' }),
    instahyre.detect({ careers_url: 'https://instahyre.example/jobs/' }),
    instahyre.detect({ careers_url: 'not a url' }),
    instahyre.detect({ careers_url: 42 }),
    instahyre.detect({}),
    instahyre.detect(null),
    instahyre.detect(undefined),
  ];
  if (detectNo.every((d) => d === null)) {
    pass('instahyre.detect() rejects http / off-host / suffix-spoof / malformed / missing / non-string URLs with null (no throw)');
  } else {
    fail(`instahyre.detect() negatives = ${JSON.stringify(detectNo)}`);
  }

  // normalizeInstahyreJob — field mapping (fixture mirrors the live shape).
  const full = normalizeInstahyreJob(
    {
      id: 509281,
      title: '  Engineering Manager  ',
      candidate_title: 'Engineering Manager',
      public_url: 'https://www.instahyre.com/job-509281-engineering-manager-at-highlevel-work-from-home/',
      locations: 'Bangalore,Mumbai',
      keywords: ['Golang'],
      employer: { id: 34978, company_name: '  HighLevel  ' },
    },
    'Fallback',
  );
  if (full && full.title === 'Engineering Manager'
      && full.url === 'https://www.instahyre.com/job-509281-engineering-manager-at-highlevel-work-from-home/'
      && full.company === 'HighLevel' && full.location === 'Bangalore, Mumbai'
      && JSON.stringify(full.locations) === JSON.stringify(['Bangalore', 'Mumbai'])
      && full.externalId === '509281'
      && JSON.stringify(full.listingIdentity) === JSON.stringify({ ats_provider: 'instahyre', board_slug: 'instahyre', posting_id: '509281' })
      && !('postedAt' in full) && !('description' in full)) {
    pass('normalizeInstahyreJob maps + trims title/url/company, splits locations, carries id → externalId + listingIdentity, omits postedAt/description (not in the payload)');
  } else {
    fail(`normalizeInstahyreJob full row = ${JSON.stringify(full)}`);
  }

  // "Work From Home" is a work model, not a place.
  const wfh = normalizeInstahyreJob({
    id: 1, title: 'R', public_url: 'https://www.instahyre.com/job-1-r/', locations: 'Chennai,Work From Home', employer: { company_name: 'Co' },
  });
  const wfhOnly = normalizeInstahyreJob({
    id: 2, title: 'R', public_url: 'https://www.instahyre.com/job-2-r/', locations: 'Work From Home', employer: { company_name: 'Co' },
  });
  if (wfh?.location === 'Chennai, Remote' && JSON.stringify(wfh?.locations) === JSON.stringify(['Chennai'])
      && wfhOnly?.location === 'Remote' && !('locations' in wfhOnly)) {
    pass('normalizeInstahyreJob keeps "Work From Home" out of locations and appends "Remote" to location ("Remote" alone when there are no places)');
  } else {
    fail(`normalizeInstahyreJob WFH rows = ${JSON.stringify({ wfh, wfhOnly })}`);
  }

  // company: an unknown employer stays unknown (''), never the board's name.
  const coBlank = normalizeInstahyreJob({ id: 3, title: 'T', public_url: 'https://www.instahyre.com/job-3-t/', employer: { company_name: '' } });
  const coMissing = normalizeInstahyreJob({ id: 4, title: 'T', public_url: 'https://www.instahyre.com/job-4-t/' });
  if (coBlank?.company === '' && coMissing?.company === '') {
    pass('normalizeInstahyreJob leaves company unknown ("") when the employer is blank / missing');
  } else {
    fail(`normalizeInstahyreJob unknown company = ${JSON.stringify({ a: coBlank?.company, b: coMissing?.company })}`);
  }

  // drops: empty title, missing url, non-https url, relative url, off-host url, non-object.
  const drops = [
    normalizeInstahyreJob({ id: 5, title: '', public_url: 'https://www.instahyre.com/job-5-x/' }),
    normalizeInstahyreJob({ id: 6, title: 'No URL' }),
    normalizeInstahyreJob({ id: 7, title: 'Insecure', public_url: 'http://www.instahyre.com/job-7-x/' }),
    normalizeInstahyreJob({ id: 8, title: 'Relative', public_url: '/job-8-x/' }),
    normalizeInstahyreJob({ id: 9, title: 'Off host', public_url: 'https://evil.example/job-9-x/' }),
    normalizeInstahyreJob(null),
  ];
  if (drops.every((r) => r === null)) pass('normalizeInstahyreJob drops empty-title / no-url / non-https / relative / off-host / non-object');
  else fail(`normalizeInstahyreJob drops = ${JSON.stringify(drops)}`);

  // externalId / listingIdentity omitted when the id is missing, blank,
  // zero, negative, fractional, non-numeric, padded, or control-bearing —
  // only a positive integer becomes an identity. A numeric string id is
  // accepted exactly as-is.
  const noId = normalizeInstahyreJob({ title: 'T', public_url: 'https://www.instahyre.com/job-10-t/' });
  const zeroId = normalizeInstahyreJob({ id: 0, title: 'T', public_url: 'https://www.instahyre.com/job-11-t/' });
  const blankId = normalizeInstahyreJob({ id: '   ', title: 'T', public_url: 'https://www.instahyre.com/job-12-t/' });
  const negId = normalizeInstahyreJob({ id: -5, title: 'T', public_url: 'https://www.instahyre.com/job-13-t/' });
  const floatId = normalizeInstahyreJob({ id: 1.5, title: 'T', public_url: 'https://www.instahyre.com/job-14-t/' });
  const alphaId = normalizeInstahyreJob({ id: '12a', title: 'T', public_url: 'https://www.instahyre.com/job-15-t/' });
  const zeroStrId = normalizeInstahyreJob({ id: '0', title: 'T', public_url: 'https://www.instahyre.com/job-16-t/' });
  const objId = normalizeInstahyreJob({ id: { v: 1 }, title: 'T', public_url: 'https://www.instahyre.com/job-17-t/' });
  const paddedId = normalizeInstahyreJob({ id: ' 509281 ', title: 'T', public_url: 'https://www.instahyre.com/job-19-t/' });
  const controlId = normalizeInstahyreJob({ id: '509281\n', title: 'T', public_url: 'https://www.instahyre.com/job-20-t/' });
  const strId = normalizeInstahyreJob({ id: '509281', title: 'T', public_url: 'https://www.instahyre.com/job-18-t/' });
  const badIds = [noId, zeroId, blankId, negId, floatId, alphaId, zeroStrId, objId, paddedId, controlId];
  if (badIds.every((r) => r && !('externalId' in r) && !('listingIdentity' in r))
      && strId?.externalId === '509281'
      && JSON.stringify(strId?.listingIdentity) === JSON.stringify({ ats_provider: 'instahyre', board_slug: 'instahyre', posting_id: '509281' })) {
    pass('normalizeInstahyreJob omits externalId + listingIdentity when the id is absent / zero / blank / negative / fractional / non-numeric / padded / control-bearing, and accepts a numeric-string id');
  } else {
    fail(`normalizeInstahyreJob id presence = ${JSON.stringify({ badIds, strId })}`);
  }

  // --- fetch() ---
  const mk = (i) => ({
    id: 500000 + i,
    title: `Role ${i}`,
    public_url: `https://www.instahyre.com/job-${500000 + i}-role-${i}/`,
    locations: 'Bangalore',
    employer: { id: 100 + i, company_name: `Co ${i}` },
  });
  const page = (items, next) => ({ objects: items, meta: { offset: 0, limit: 35, total_count: 49817, previous: null, next } });
  // A no-op sleep stub keeps retry backoff instant in the failure tests.
  const ctxWith = (fetchJson, extra = {}) => ({ fetchJson, sleep: async () => {}, ...extra });

  // fetch(): pagination by self-built ?limit=35&offset=N, stop on a short page.
  const page1 = Array.from({ length: 35 }, (_, i) => mk(i)); // full page → continue
  const page2 = [mk(35), mk(36), { id: 999, title: '', public_url: 'https://www.instahyre.com/job-999-bad/' }]; // short page (3 < 35) → stop; 1 drop
  const requested = [];
  const pagedFetch = async (url, opts) => {
    requested.push({ url, redirect: opts?.redirect });
    const u = new URL(url);
    const offset = Number(u.searchParams.get('offset'));
    if (offset === 0) return page(page1, '/api/v1/job_search?limit=35&offset=35');
    if (offset === 35) return page(page2, null);
    return page([], null);
  };
  const paged = await instahyre.fetch({ name: 'Instahyre' }, ctxWith(pagedFetch));
  if (requested.length === 2
      && requested[0].url === 'https://www.instahyre.com/api/v1/job_search?limit=35&offset=0'
      && requested[1].url === 'https://www.instahyre.com/api/v1/job_search?limit=35&offset=35') {
    pass('instahyre.fetch() builds ?limit=35&offset=N URLs itself and stops after the short page');
  } else {
    fail(`instahyre.fetch() requested = ${JSON.stringify(requested.map((r) => r.url))}`);
  }
  if (requested.every((r) => r.redirect === 'error')) pass('instahyre.fetch() passes redirect:"error" on every page (SSRF guard)');
  else fail(`instahyre.fetch() redirect opts = ${JSON.stringify(requested.map((r) => r.redirect))}`);
  if (paged.length === 37) pass('instahyre.fetch() aggregates valid jobs across pages (35 + 2, dropping the empty-title row)');
  else fail(`instahyre.fetch() returned ${paged.length} jobs (expected 37)`);
  if (paged[0].externalId === '500000' && paged[36].externalId === '500036') {
    pass('instahyre.fetch() carries the payload id through as externalId');
  } else {
    fail(`instahyre.fetch() externalId = ${JSON.stringify({ first: paged[0]?.externalId, last: paged[36]?.externalId })}`);
  }

  // entry max_pages: an explicit sample, only the first page is requested even
  // though it is full. (The partial-read warning is silenced here; it is
  // asserted in its own case below.)
  const capRequested = [];
  const origErr = console.error;
  console.error = () => {};
  let capped;
  try {
    capped = await instahyre.fetch(
      { name: 'Instahyre', max_pages: 1 },
      ctxWith(async (url) => { capRequested.push(url); return page(Array.from({ length: 35 }, (_, i) => mk(i)), '/api/v1/job_search?limit=35&offset=35'); }),
    );
  } finally {
    console.error = origErr;
  }
  if (capRequested.length === 1 && capRequested[0] === 'https://www.instahyre.com/api/v1/job_search?limit=35&offset=0') {
    pass('instahyre.fetch() honors max_pages (stops at the cap even on a full page)');
  } else {
    fail(`instahyre.fetch() max_pages:1 requested ${JSON.stringify(capRequested)}`);
  }
  if (capped?.truncated?.reason === 'entry-limit' && capped.truncated.fetched === 35) {
    pass('instahyre.fetch() marks a max_pages sample truncated { reason: "entry-limit", fetched: 35 }');
  } else {
    fail(`instahyre.fetch() capped truncated = ${JSON.stringify(capped?.truncated)}`);
  }

  // ctx.maxPages: 1 (verify-portals probe) → exactly one list request, and
  // the probe ceiling is not the entry's cap, so no truncated marker.
  const probeRequested = [];
  const probed = await instahyre.fetch(
    { name: 'Instahyre' },
    ctxWith(async (url) => { probeRequested.push(url); return page(Array.from({ length: 35 }, (_, i) => mk(i)), '/api/v1/job_search?limit=35&offset=35'); }, { maxPages: 1 }),
  );
  if (probeRequested.length === 1) pass('instahyre.fetch() issues exactly one list request under ctx.maxPages: 1 (probe)');
  else fail(`instahyre.fetch() probe requested ${JSON.stringify(probeRequested)}`);
  if (!('truncated' in probed)) pass('instahyre.fetch() does not mark a probe-capped result truncated');
  else fail(`instahyre.fetch() probe truncated = ${JSON.stringify(probed.truncated)}`);

  // Empty board: a present-and-empty objects array → [].
  const empty = await instahyre.fetch({ name: 'Instahyre' }, ctxWith(async () => page([], null)));
  if (Array.isArray(empty) && empty.length === 0) pass('instahyre.fetch() returns [] for a present-and-empty objects array');
  else fail(`instahyre.fetch() empty board = ${JSON.stringify(empty)}`);

  // Broken envelope: objects missing / wrong-typed / bare non-object → descriptive throw.
  const badShapes = [
    async () => ({ wrong: true }),
    async () => ({ objects: null }),
    async () => ({ objects: {} }),
    async () => null,
  ];
  let badThrows = 0;
  for (const bad of badShapes) {
    try {
      await instahyre.fetch({ name: 'X' }, ctxWith(bad));
    } catch (e) {
      if (/unexpected API response/.test(e.message)) badThrows += 1;
    }
  }
  if (badThrows === badShapes.length) pass('instahyre.fetch() throws on a missing / wrong-typed / absent objects envelope');
  else fail(`instahyre.fetch() threw on ${badThrows}/${badShapes.length} bad envelopes`);

  // Result-window refusal: a 400 "Result window is too large" on a later page
  // ends the walk with the pages already collected — no throw, no cap warning.
  const windowErrors = [];
  const origError = console.error;
  console.error = (...args) => { windowErrors.push(args.join(' ')); };
  try {
    const windowFetch = async (url) => {
      const offset = Number(new URL(url).searchParams.get('offset'));
      if (offset === 0) return page(Array.from({ length: 35 }, (_, i) => mk(i)), '/api/v1/job_search?limit=35&offset=35');
      const err = new Error('HTTP 400 Bad Request');
      err.status = 400;
      err.body = '{"error": "Result window is too large. Offset + limit (35 + 35) must be less than or equal to 10000."}';
      throw err;
    };
    const windowed = await instahyre.fetch({ name: 'Instahyre' }, ctxWith(windowFetch));
    if (windowed.length === 35 && windowed.truncated?.reason === 'source-window' && windowErrors.some((m) => /partly read \(source-window/.test(m))) {
      pass('instahyre.fetch() treats the result-window 400 as the source\'s window: keeps page 1, reported partial (source-window)');
    } else {
      fail(`instahyre.fetch() result-window: jobs=${windowed.length} errors=${JSON.stringify(windowErrors)}`);
    }
  } finally {
    console.error = origError;
  }

  // No page cap (the old walk stopped at 100 pages = 3,500 by default): a
  // 49,817-posting board is read to the source's own 10,000-row window (285
  // pages; the page at offset 9,975 would pass it and is never requested) and
  // reported partial 'source-window', since postings beyond were never read.
  const windowEndErrors = [];
  console.error = (...args) => { windowEndErrors.push(args.join(' ')); };
  try {
    let windowCalls = 0;
    const windowEnd = await instahyre.fetch(
      { name: 'Instahyre' },
      ctxWith(async (url) => {
        windowCalls++;
        const offset = Number(new URL(url).searchParams.get('offset'));
        return page(Array.from({ length: 35 }, (_, i) => mk(offset + i)), `/api/v1/job_search?limit=35&offset=${offset + 35}`);
      }),
    );
    if (windowEnd.length === 285 * 35 && windowCalls === 285 && windowEnd.truncated?.reason === 'source-window' && windowEnd.truncated.fetched === 285 * 35
        && windowEndErrors.some((m) => /partly read \(source-window/.test(m))) {
      pass('instahyre.fetch() reads a 49,817-posting board to the 10,000-row window (285 pages) and reports it partial { reason: "source-window" }');
    } else {
      fail(`instahyre.fetch() window end: jobs=${windowEnd.length} calls=${windowCalls} truncated=${JSON.stringify(windowEnd.truncated)} errors=${JSON.stringify(windowEndErrors)}`);
    }
  } finally {
    console.error = origError;
  }

  // A board below the window (5,000 postings, past the old 100-page default)
  // is read whole and ends on its short last page, unreported.
  {
    const bigErrors = [];
    console.error = (...args) => { bigErrors.push(args.join(' ')); };
    try {
      let bigCalls = 0;
      const TOTAL = 5000;
      const big = await instahyre.fetch(
        { name: 'Instahyre' },
        ctxWith(async (url) => {
          bigCalls++;
          const offset = Number(new URL(url).searchParams.get('offset'));
          const n = Math.max(0, Math.min(35, TOTAL - offset));
          return page(Array.from({ length: n }, (_, i) => mk(offset + i)), offset + n < TOTAL ? `/api/v1/job_search?limit=35&offset=${offset + 35}` : null);
        }),
      );
      if (big.length === TOTAL && new Set(big.map((j) => j.url)).size === TOTAL && bigCalls === Math.ceil(TOTAL / 35) && !boardTruncation(big) && bigErrors.length === 0) {
        pass('instahyre.fetch() reads a 5,000-posting board (143 pages, past the old 100-page default) whole, unreported');
      } else {
        fail(`instahyre.fetch() big board: jobs=${big.length} calls=${bigCalls} truncated=${JSON.stringify(big.truncated)} errors=${JSON.stringify(bigErrors)}`);
      }
    } finally {
      console.error = origError;
    }
  }

  // Transient failure on page 2 that retry cannot clear: keeps page 1, warns
  // a fetch error, and does NOT fire the "raise max_pages" warning.
  const fetchErrors = [];
  console.error = (...args) => { fetchErrors.push(args.join(' ')); };
  try {
    let calls = 0;
    const flakyFetch = async (url) => {
      calls += 1;
      const offset = Number(new URL(url).searchParams.get('offset'));
      if (offset === 0) return page(Array.from({ length: 35 }, (_, i) => mk(i)), '/api/v1/job_search?limit=35&offset=35');
      const err = new Error('HTTP 503 Service Unavailable');
      err.status = 503;
      throw err;
    };
    const kept = await instahyre.fetch({ name: 'Instahyre' }, ctxWith(flakyFetch));
    // 1 initial + 2 retries on page 2 = 3 calls for page 2 (default policy).
    if (kept.length === 35 && calls === 4 && !fetchErrors.some((m) => m.includes('raise max_pages'))) {
      pass('instahyre.fetch() keeps pages so far on an exhausted transient failure (no raise-max_pages warning)');
    } else {
      fail(`instahyre.fetch() transient failure: jobs=${kept.length} calls=${calls} errors=${JSON.stringify(fetchErrors)}`);
    }
  } finally {
    console.error = origError;
  }

  // A fetch error on page 2 (after a good page 1) marks the partial result
  // truncated 'fetch-error': the pages already read stay, the rest of the
  // board is unread — the same partial signal as the computrabajo walk.
  const page2Errors = [];
  console.error = (...args) => { page2Errors.push(args.join(' ')); };
  try {
    const flakyFetch2 = async (url) => {
      const offset = Number(new URL(url).searchParams.get('offset'));
      if (offset === 0) return page(Array.from({ length: 35 }, (_, i) => mk(i)), '/api/v1/job_search?limit=35&offset=35');
      const err = new Error('HTTP 503 Service Unavailable');
      err.status = 503;
      throw err;
    };
    const kept2 = await instahyre.fetch({ name: 'Instahyre' }, ctxWith(flakyFetch2));
    if (kept2.length === 35 && kept2.truncated?.reason === 'fetch-error' && kept2.truncated.fetched === 35 && !page2Errors.some((m) => m.includes('raise max_pages'))) {
      pass('instahyre.fetch() marks a page-2 fetch failure truncated { reason: "fetch-error", fetched: 35 } (no cap warning)');
    } else {
      fail(`instahyre.fetch() page-2 failure: jobs=${kept2.length} truncated=${JSON.stringify(kept2.truncated)} errors=${JSON.stringify(page2Errors)}`);
    }
  } finally {
    console.error = origError;
  }

  // Sample warning: an entry max_pages that cuts a healthy board says so.
  const capErrors = [];
  console.error = (...args) => { capErrors.push(args.join(' ')); };
  try {
    await instahyre.fetch(
      { name: 'Instahyre', max_pages: 1 },
      ctxWith(async () => page(Array.from({ length: 35 }, (_, i) => mk(i)), '/api/v1/job_search?limit=35&offset=35')),
    );
    if (capErrors.some((m) => /instahyre: Instahyre partly read \(entry-limit/.test(m))) {
      pass('instahyre.fetch() warns "partly read (entry-limit)" when an entry max_pages cuts a healthy board');
    } else {
      fail(`instahyre.fetch() cap warning missing: ${JSON.stringify(capErrors)}`);
    }
  } finally {
    console.error = origError;
  }

  // A ctx.fetch* rejection while ctx.maxPages is set propagates unwrapped.
  let probeThrew = null;
  try {
    await instahyre.fetch(
      { name: 'Instahyre' },
      ctxWith(async () => {
        const err = new Error('HTTP 500 probe');
        err.status = 500;
        throw err;
      }, { maxPages: 1 }),
    );
  } catch (e) {
    probeThrew = e;
  }
  if (probeThrew && probeThrew.message === 'HTTP 500 probe') {
    pass('instahyre.fetch() propagates a ctx.fetchJson rejection unwrapped while probing (maxPages set)');
  } else {
    fail(`instahyre.fetch() probe rejection = ${JSON.stringify(probeThrew?.message)}`);
  }

  // listingIdentity: the payload id becomes the strong identity, and the same
  // posting under a different public_url slug is already seen.
  {
    const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const fetchJobs = (items) => instahyre.fetch({ name: 'Instahyre' }, ctxWith(async () => page(items, null)));
    const [row] = await fetchJobs([mk(0)]);
    const identity = row?.listingIdentity;
    if (identity?.ats_provider === 'instahyre' && identity?.board_slug === 'instahyre' && identity?.posting_id === '500000'
        && Object.keys(identity).length === 3) {
      pass('instahyre.fetch() returns the instahyre/instahyre/<job id> listingIdentity');
    } else {
      fail(`instahyre identity = ${JSON.stringify(identity)}`);
    }

    // Same posting, re-slugged public URL (title edited on the board): URL
    // dedup alone would treat it as new; the identity joins the two.
    const reslugged = { ...row, url: 'https://www.instahyre.com/job-500000-role-0-updated-title/' };
    const seen = new Set();
    markOfferSeen(row, seen);
    if (isOfferSeen(reslugged, seen)) {
      pass('the same instahyre posting under a re-slugged public URL is already seen (one row, not two)');
    } else {
      fail('instahyre re-slugged URL was not recognised as the same posting');
    }

    const [other] = await fetchJobs([mk(1)]);
    if (listingIdentityToken(other) && listingIdentityToken(other) !== listingIdentityToken(row) && !isOfferSeen(other, seen)) {
      pass('a different instahyre job id on the same board is a different listing');
    } else {
      fail(`other token = ${listingIdentityToken(other)}`);
    }
  }

} catch (e) {
  fail(`instahyre provider tests crashed: ${e.message}`);
}
