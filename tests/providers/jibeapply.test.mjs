// tests/providers/jibeapply.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — jibeapply');

try {
  const jibeapplyModule = await import(pathToFileURL(join(ROOT, 'providers/jibeapply.mjs')).href);
  const jibeapply = jibeapplyModule.default;
  const { parseJibeapplyResponse } = jibeapplyModule;

  if (jibeapply.id === 'jibeapply') pass('jibeapply.id is "jibeapply"');
  else fail(`jibeapply.id is ${JSON.stringify(jibeapply.id)}`);

  // detect() — /jobs path → /api/jobs
  const hit = jibeapply.detect({ name: 'Acme', careers_url: 'https://acme.jibeapply.com/jobs?location=Germany' });
  if (hit && hit.url === 'https://acme.jibeapply.com/api/jobs?location=Germany') {
    pass('jibeapply.detect() rewrites /jobs → /api/jobs');
  } else {
    fail(`jibeapply.detect() returned ${JSON.stringify(hit)}`);
  }

  // detect() — /api/jobs already present (idempotent)
  const hitApi = jibeapply.detect({ name: 'X', careers_url: 'https://acme.jibeapply.com/api/jobs' });
  if (hitApi && hitApi.url === 'https://acme.jibeapply.com/api/jobs') {
    pass('jibeapply.detect() leaves already-correct /api/jobs URL unchanged');
  } else {
    fail(`jibeapply.detect(api) returned ${JSON.stringify(hitApi)}`);
  }

  // detect() — null cases
  if (jibeapply.detect({ name: 'X', careers_url: 'https://example.com/jobs' }) === null) {
    pass('jibeapply.detect() returns null for non-jibeapply URL');
  } else {
    fail('jibeapply.detect() should return null for non-jibeapply URL');
  }

  // Path-spoofed: jibeapply.com in path, not host
  if (jibeapply.detect({ name: 'Spoof', careers_url: 'https://evil.example/acme.jibeapply.com/jobs' }) === null) {
    pass('jibeapply.detect() rejects path-spoofed URL');
  } else {
    fail('jibeapply.detect() must NOT detect path-spoofed URLs');
  }

  // Non-string careers_url
  if (jibeapply.detect({ name: 'X', careers_url: 42 }) === null) {
    pass('jibeapply.detect() returns null for non-string careers_url');
  } else {
    fail('jibeapply.detect() should return null for non-string careers_url');
  }

  // HTTP (non-HTTPS) must not be detected
  if (jibeapply.detect({ name: 'X', careers_url: 'http://acme.jibeapply.com/jobs' }) === null) {
    pass('jibeapply.detect() rejects HTTP (non-HTTPS) URL');
  } else {
    fail('jibeapply.detect() should reject HTTP URLs');
  }

  // parseJibeapplyResponse — normalization
  const entry = { name: 'Acme', careers_url: 'https://acme.jibeapply.com/jobs' };
  const sampleJson = {
    jobs: [
      { title: 'Senior QA', slug: 'senior-qa-berlin', city: 'Berlin', country: 'Germany', hiring_organization: 'Acme GmbH' },
      { title: 'Backend Dev', req_id: 'REQ-123', full_location: 'Remote, Germany' },
      { data: { title: 'Wrapped Job', slug: 'wrapped-job', city: 'Munich', country: 'Germany' } },
      { title: '', slug: 'no-title' },          // missing title — skip
      { title: 'No Slug' },                      // missing slug/req_id — skip
    ],
  };
  const parsedJibe = parseJibeapplyResponse(sampleJson, entry);

  if (parsedJibe.length === 3) pass('parseJibeapplyResponse extracts 3 valid jobs');
  else fail(`parseJibeapplyResponse returned ${parsedJibe.length} jobs, expected 3`);

  if (parsedJibe[0].url === 'https://acme.jibeapply.com/jobs/senior-qa-berlin') {
    pass('parseJibeapplyResponse builds URL from origin + /jobs/ + slug');
  } else {
    fail(`row 0 url = ${JSON.stringify(parsedJibe[0].url)}`);
  }

  if (parsedJibe[0].location === 'Berlin, Germany') {
    pass('parseJibeapplyResponse builds location from city/country');
  } else {
    fail(`row 0 location = ${JSON.stringify(parsedJibe[0].location)}`);
  }

  if (parsedJibe[0].company === 'Acme GmbH') {
    pass('parseJibeapplyResponse uses hiring_organization when present');
  } else {
    fail(`row 0 company = ${JSON.stringify(parsedJibe[0].company)}`);
  }

  if (parsedJibe[1].url.includes('REQ-123') && parsedJibe[1].location === 'Remote, Germany') {
    pass('parseJibeapplyResponse uses req_id and full_location');
  } else {
    fail(`row 1 = ${JSON.stringify(parsedJibe[1])}`);
  }

  if (parsedJibe[2].title === 'Wrapped Job') {
    pass('parseJibeapplyResponse unwraps item.data');
  } else {
    fail(`row 2 title = ${JSON.stringify(parsedJibe[2].title)}`);
  }

  // parseJibeapplyResponse — falls back to entry.name when hiring_organization missing
  const noOrg = parseJibeapplyResponse({ jobs: [{ title: 'Dev', slug: 'dev', city: 'Berlin', country: 'Germany' }] }, entry);
  if (noOrg[0].company === 'Acme') {
    pass('parseJibeapplyResponse falls back to entry.name when hiring_organization missing');
  } else {
    fail(`fallback company = ${JSON.stringify(noOrg[0].company)}`);
  }

  // parseJibeapplyResponse — empty input
  if (parseJibeapplyResponse({}, entry).length === 0) pass('parseJibeapplyResponse({}) → empty result');
  else fail('parseJibeapplyResponse({}) should be empty');

  // parseJibeapplyResponse — falls back to entry.api's origin when careers_url
  // can't be parsed, so job URLs stay absolute instead of degrading to "/jobs/<slug>"
  const malformedCareersEntry = { name: 'Widget Co', careers_url: 'jobs.widgetco.com', api: 'https://jobs.widgetco.com/api/jobs' };
  const apiOriginFallback = parseJibeapplyResponse({ jobs: [{ title: 'Dev', slug: 'dev-1' }] }, malformedCareersEntry);
  if (apiOriginFallback[0]?.url === 'https://jobs.widgetco.com/jobs/dev-1') {
    pass('parseJibeapplyResponse falls back to entry.api origin for a malformed careers_url');
  } else {
    fail(`parseJibeapplyResponse api-origin fallback: url = ${JSON.stringify(apiOriginFallback[0]?.url)}`);
  }

  // parseJibeapplyResponse — null/undefined entries in jobs must be skipped, not crash
  const sparseJson = { jobs: [null, undefined, { title: 'Real Job', slug: 'real-job' }] };
  try {
    const parsedSparse = parseJibeapplyResponse(sparseJson, entry);
    if (parsedSparse.length === 1 && parsedSparse[0].title === 'Real Job') {
      pass('parseJibeapplyResponse skips null/undefined entries without crashing');
    } else {
      fail(`parseJibeapplyResponse sparse result = ${JSON.stringify(parsedSparse)}`);
    }
  } catch (e3) {
    fail(`parseJibeapplyResponse should not throw on null/undefined entries: ${e3.message}`);
  }

  // A later page without its `jobs` array is a page that could not be read:
  // page 1 is kept and the walk is reported partial, never a complete board.
  {
    const origErr = console.error;
    console.error = () => {};
    let broken;
    try {
      broken = await jibeapply.fetch(entry, {
        transport: 'http', sleep: async () => {},
        fetchJson: async (url) => (new URL(url).searchParams.get('page')
          ? { error: 'temporarily unavailable' }
          : { totalCount: 15, count: 10, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `Job ${i}`, slug: `job-${i}` })) }),
      });
    } finally { console.error = origErr; }
    if (broken.length === 10 && broken.truncated?.reason === 'malformed-page') pass('jibeapply.fetch() reports a later page without jobs[] as a partial read, not the end');
    else fail(`jibeapply missing jobs[]: ${broken.length} jobs, truncated=${JSON.stringify(broken.truncated)}`);
  }

  // A transient 503 on a later page is retried before the walk gives up on it.
  {
    let p2 = 0;
    const retried = await jibeapply.fetch(entry, {
      transport: 'http', sleep: async () => {},
      fetchJson: async (url) => {
        if (!new URL(url).searchParams.get('page')) return { totalCount: 15, count: 10, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `Job ${i}`, slug: `job-${i}` })) };
        if (++p2 === 1) throw Object.assign(new Error('HTTP 503'), { status: 503 });
        return { totalCount: 15, count: 10, jobs: [{ title: 'Late', slug: 'late' }] };
      },
    });
    if (retried.length === 11 && p2 === 2 && !retried.truncated) pass('jibeapply.fetch() retries a transient later-page 503');
    else fail(`jibeapply transient 503: ${retried.length} jobs, ${p2} page-2 requests, truncated=${JSON.stringify(retried.truncated)}`);
  }

  // fetch() pagination — 2 pages
  let pageRequests = 0;
  const fetchedJibe = await jibeapply.fetch(entry, {
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async (url) => {
      pageRequests++;
      const u = new URL(url);
      const page = parseInt(u.searchParams.get('page') || '1', 10);
      if (page === 1) {
        return { totalCount: 15, count: 10, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `Job ${i}`, slug: `job-${i}` })) };
      }
      return { totalCount: 15, count: 10, jobs: Array.from({ length: 5 }, (_, i) => ({ title: `Job p2-${i}`, slug: `job-p2-${i}` })) };
    },
  });
  if (pageRequests === 2 && fetchedJibe.length === 15) {
    pass('jibeapply.fetch() paginates across 2 pages (10+5=15)');
  } else {
    fail(`jibeapply fetch pagination: requests=${pageRequests}, total=${fetchedJibe.length} (expected 2/15)`);
  }

  // Pagination ends only on proof of the board's end, never on a count. The old
  // provider stopped at a 50-page default (500 postings) and a 500-page ceiling.
  const originalConsoleError = console.error;
  const bigBoard = (n, perPage) => {
    const calls = [];
    return {
      calls,
      ctx: {
        transport: 'http',
        fetchText: async () => { throw new Error('fetchText not expected'); },
        fetchJson: async (url) => {
          const page = parseInt(new URL(url).searchParams.get('page') || '1', 10);
          calls.push(page);
          const start = (page - 1) * perPage;
          const len = Math.max(0, Math.min(perPage, n - start));
          return { totalCount: n, count: perPage, jobs: Array.from({ length: len }, (_, i) => ({ title: `Job ${start + i}`, slug: `job-${start + i}` })) };
        },
      },
    };
  };
  // (a) 5,005 postings over 501 pages (10x the old default, past the old 500-page ceiling): read whole.
  const whole = bigBoard(5005, 10);
  const bigWarnings = [];
  console.error = (msg) => bigWarnings.push(msg);
  let fetchedWhole;
  try { fetchedWhole = await jibeapply.fetch(entry, whole.ctx); } finally { console.error = originalConsoleError; }
  if (fetchedWhole.length === 5005 && whole.calls.length === 501 && !boardTruncation(fetchedWhole) && bigWarnings.length === 0) {
    pass('jibeapply.fetch() reads a 5,005-posting board whole (501 requests, ends on the short last page, not reported partial)');
  } else {
    fail(`jibeapply big board: jobs=${fetchedWhole.length}, requests=${whole.calls.length}, truncation=${JSON.stringify(boardTruncation(fetchedWhole))}, warnings=${JSON.stringify(bigWarnings)}`);
  }
  // An exact multiple of the page size ends on the empty page after it (one extra request).
  const exact = bigBoard(5000, 10);
  const fetchedExact = await jibeapply.fetch(entry, exact.ctx);
  if (fetchedExact.length === 5000 && exact.calls.length === 501 && !boardTruncation(fetchedExact)) {
    pass('jibeapply.fetch() ends an exact-multiple board on the empty page after it');
  } else {
    fail(`jibeapply exact-multiple board: jobs=${fetchedExact.length}, requests=${exact.calls.length}`);
  }
  // An inflated totalCount does not keep the walk going: the board's own short page ends it.
  const inflated = bigBoard(25, 10);
  inflated.ctx.fetchJson = ((orig) => async (url) => ({ ...(await orig(url)), totalCount: 1_000_000 }))(inflated.ctx.fetchJson);
  const fetchedInflated = await jibeapply.fetch(entry, inflated.ctx);
  if (fetchedInflated.length === 25 && inflated.calls.join(',') === '1,2,3' && !boardTruncation(fetchedInflated)) {
    pass('jibeapply.fetch() ignores an inflated totalCount and ends on the short page');
  } else {
    fail(`jibeapply inflated total: jobs=${fetchedInflated.length}, calls=${inflated.calls}`);
  }
  // A server that ignores ?page= (same rows every time) ends on the repeated page.
  let loopCalls = 0;
  const fetchedLoop = await jibeapply.fetch(entry, {
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async () => { loopCalls++; return { totalCount: 1_000_000, count: 10, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `Job ${i}`, slug: `job-${i}` })) }; },
  });
  // The walk stops there; with totalCount still claiming more than was read,
  // the stop is reported partial (repeated-page), never a whole board.
  if (loopCalls === 2 && fetchedLoop.length === 10 && boardTruncation(fetchedLoop)?.reason === 'repeated-page') {
    pass('jibeapply.fetch() ends when a page repeats ids already seen, reported partial while the total claims more');
  } else {
    fail(`jibeapply page-ignoring server: requests=${loopCalls}, jobs=${fetchedLoop.length}`);
  }
  // (c) entry max_pages is an explicit sample, reported as a partial read.
  const limited = bigBoard(5005, 10);
  const limitWarnings = [];
  console.error = (msg) => limitWarnings.push(msg);
  let fetchedLimited;
  try { fetchedLimited = await jibeapply.fetch({ ...entry, max_pages: 3 }, limited.ctx); } finally { console.error = originalConsoleError; }
  const limitT = boardTruncation(fetchedLimited);
  if (fetchedLimited.length === 30 && limited.calls.length === 3 && limitT?.reason === 'entry-limit' && limitT.total === 5005
      && limitWarnings.some(w => /partly read \(entry-limit/.test(w))) {
    pass('jibeapply.fetch() honours entry max_pages as a reported entry-limit');
  } else {
    fail(`jibeapply entry max_pages: jobs=${fetchedLimited.length}, requests=${limited.calls.length}, truncation=${JSON.stringify(limitT)}, warnings=${JSON.stringify(limitWarnings)}`);
  }

  // page_size is opt-in: sends limit=N (capped at 100), reaches more postings per request.
  const sizeUrls = [];
  const sizeEntry = { name: 'PetCo', careers_url: 'https://careers.petco.example/jobs', api: 'https://careers.petco.example/api/jobs', page_size: 100 };
  const fetchedSized = await jibeapply.fetch(sizeEntry, {
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async (url) => {
      sizeUrls.push(url);
      const page = parseInt(new URL(url).searchParams.get('page') || '1', 10);
      const n = page === 3 ? 50 : 100;
      return { totalCount: 250, count: 250, jobs: Array.from({ length: n }, (_, i) => ({ title: `J${page}-${i}`, slug: `j${page}-${i}` })) };
    },
  });
  if (sizeUrls.length === 3 && fetchedSized.length === 250 && sizeUrls.every(u => new URL(u).searchParams.get('limit') === '100')) {
    pass('jibeapply.fetch() honors entry.page_size via limit= on every request');
  } else {
    fail(`jibeapply page_size: urls=${JSON.stringify(sizeUrls)}, total=${fetchedSized.length}`);
  }
  const sizeCapUrls = [];
  await jibeapply.fetch({ ...sizeEntry, page_size: 5000 }, {
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async (url) => { sizeCapUrls.push(url); return { totalCount: 1, count: 1, jobs: [{ title: 'A', slug: 'a' }] }; },
  });
  if (new URL(sizeCapUrls[0]).searchParams.get('limit') === '100') {
    pass('jibeapply.fetch() caps page_size at 100');
  } else {
    fail(`jibeapply page_size cap: ${sizeCapUrls[0]}`);
  }

  // so far instead of discarding everything (sequential, not Promise.all),
  // and the failure itself is visible (console.error), not silent.
  let flakyRequests = 0;
  const jibeFlakyWarnings = [];
  console.error = (msg) => jibeFlakyWarnings.push(msg);
  let fetchedFlaky;
  try {
    fetchedFlaky = await jibeapply.fetch(entry, {
      transport: 'http',
      fetchText: async () => { throw new Error('fetchText not expected'); },
      fetchJson: async (url) => {
        flakyRequests++;
        const u = new URL(url);
        const page = parseInt(u.searchParams.get('page') || '1', 10);
        if (page === 3) throw new Error('HTTP 503');
        return { totalCount: 40, count: 10, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `Job p${page}-${i}`, slug: `job-p${page}-${i}` })) };
      },
    });
  } finally {
    console.error = originalConsoleError;
  }
  if (flakyRequests === 3 && fetchedFlaky.length === 20) {
    pass('jibeapply.fetch() returns partial results when a later page fails');
  } else {
    fail(`jibeapply fetch partial failure: requests=${flakyRequests}, total=${fetchedFlaky.length} (expected 3/20)`);
  }
  if (jibeFlakyWarnings.some(w => /page \d+ fetch failed/.test(w))) {
    pass('jibeapply.fetch() warns (console.error) when a page fetch fails mid-pagination');
  } else {
    fail(`jibeapply fetch page failure: expected a fetch-failed warning, got ${JSON.stringify(jibeFlakyWarnings)}`);
  }
  if (boardTruncation(fetchedFlaky)?.reason === 'fetch-error') {
    pass('jibeapply.fetch() reports a failed-page board as a partial read (fetch-error)');
  } else {
    fail(`jibeapply failed-page board should be reported fetch-error, got ${JSON.stringify(boardTruncation(fetchedFlaky))}`);
  }

  // A health probe caps the walk at ctx.maxPages; with maxPages 1 only page 1 is requested.
  const probePages = [];
  const page2Error = new Error('HTTP 503');
  const probeFetch = (maxPages) => jibeapply.fetch(entry, {
    transport: 'http',
    maxPages,
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async (url) => {
      const pg = new URL(url).searchParams.get('page') || '1';
      probePages.push(pg);
      if (pg === '2') throw page2Error;
      return { totalCount: 40, count: 10, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `J${i}`, slug: `j${i}` })) };
    },
  });
  console.error = () => {};
  let probeOne;
  try { probeOne = await probeFetch(1); } finally { console.error = originalConsoleError; }
  if (probePages.join(',') === '1' && probeOne.length === 10 && !boardTruncation(probeOne)) pass('jibeapply.fetch() probe with maxPages 1 requests only page 1, silently');
  else fail(`jibeapply probe maxPages 1: pages=${probePages}`);

  // A probe allowed more pages still propagates a later-page failure.
  let probeThrew = false;
  let probeErr = null;
  probePages.length = 0;
  console.error = () => {};
  try { await probeFetch(2); } catch (e) { probeThrew = true; probeErr = e; } finally { console.error = originalConsoleError; }
  if (probeThrew && probeErr === page2Error && probePages.join(',') === '1,2') pass('jibeapply.fetch() propagates a page failure during a probe');
  else fail(`jibeapply probe should throw the original page-2 error after requesting pages 1,2; got ${probeErr?.message}, pages=${probePages}`);

  // fetch() with explicit entry.api (non-jibeapply.com host)
  let explicitApiUrl = null;
  const brandedEntry = { name: 'Widget Co', careers_url: 'https://jobs.widgetco.com/jobs', api: 'https://jobs.widgetco.com/api/jobs?internal=false' };
  await jibeapply.fetch(brandedEntry, {
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async (url) => { explicitApiUrl = url; return { totalCount: 3, count: 3, jobs: [{ title: 'Dev', slug: 'dev-1' }] }; },
  });
  if (explicitApiUrl && explicitApiUrl.startsWith('https://jobs.widgetco.com/api/jobs')) {
    pass('jibeapply.fetch() uses entry.api for non-jibeapply.com hosts');
  } else {
    fail(`jibeapply.fetch() with entry.api called url=${JSON.stringify(explicitApiUrl)}`);
  }

  // fetch() with entry.api — iCIMS-hosted JibeApply pattern: count === totalCount but jobs.length < count
  let brandedRequests = 0;
  const fetchedBranded = await jibeapply.fetch(brandedEntry, {
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText not expected'); },
    fetchJson: async (url) => {
      brandedRequests++;
      const u = new URL(url);
      const page = parseInt(u.searchParams.get('page') || '1', 10);
      // count === totalCount (iCIMS-hosted pattern), jobs only has page-worth of items
      if (page === 1) return { totalCount: 15, count: 15, jobs: Array.from({ length: 10 }, (_, i) => ({ title: `J${i}`, slug: `j-${i}` })) };
      return { totalCount: 15, count: 15, jobs: Array.from({ length: 5 }, (_, i) => ({ title: `J2-${i}`, slug: `j2-${i}` })) };
    },
  });
  if (brandedRequests === 2 && fetchedBranded.length === 15) {
    pass('jibeapply.fetch() paginates when count===totalCount but jobs.length < count');
  } else {
    fail(`jibeapply fetch iCIMS pattern: requests=${brandedRequests}, total=${fetchedBranded.length} (expected 2/15)`);
  }

  // fetch() throws when both entry.api is HTTP and careers_url is non-jibeapply.com
  // (no valid API URL can be derived from either source)
  try {
    await jibeapply.fetch({ name: 'X', careers_url: 'https://jobs.example.com/jobs', api: 'http://evil.com/api/jobs' }, {
      fetchText: async () => '', fetchJson: async () => { throw new Error('should not reach'); },
    });
    fail('jibeapply.fetch() should throw when no valid API URL can be derived');
  } catch (e2) {
    if (/cannot derive API URL/i.test(e2.message)) pass('jibeapply.fetch() throws when HTTP entry.api and non-jibeapply careers_url');
    else fail(`jibeapply.fetch() wrong error: ${e2.message}`);
  }

} catch (e) {
  fail(`jibeapply provider tests crashed: ${e.message}`);
}

