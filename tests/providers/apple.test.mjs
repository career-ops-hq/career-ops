// tests/providers/apple.test.mjs — apple provider contract.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';

console.log('\nProvider — apple');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/apple.mjs')).href);
  const provider = mod.default;
  const { buildLocationFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

  if (provider.id === 'apple') pass('apple.id is "apple"');
  else fail(`apple.id is ${JSON.stringify(provider.id)}`);

  const hit = provider.detect({ name: 'X', careers_url: 'https://jobs.apple.com/en-us/search' });
  if (hit && hit.url) pass('apple.detect() resolves its careers host to an endpoint');
  else fail(`apple.detect() returned ${JSON.stringify(hit)}`);

  // The host must be compared exactly. A substring match would let
  // https://evil.example.com/jobs.apple.com/ and https://jobs.apple.com.evil.example.com/
  // both claim this provider and point the scanner at an attacker's server.
  const pathHijack = provider.detect({ name: 'X', careers_url: 'https://evil.example.com/jobs.apple.com/careers' });
  const suffixHijack = provider.detect({ name: 'X', careers_url: 'https://jobs.apple.com.evil.example.com/careers' });
  if (pathHijack === null && suffixHijack === null) {
    pass('apple.detect() compares the host exactly (path and suffix hijacks rejected)');
  } else {
    fail(`apple.detect() hijackable: path=${JSON.stringify(pathHijack)} suffix=${JSON.stringify(suffixHijack)}`);
  }

  if (provider.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('apple.detect() returns null for an unrelated host');
  } else {
    fail('apple.detect() should return null for an unrelated host');
  }

  if (provider.detect({ name: 'X', careers_url: null }) === null && provider.detect({ name: 'X', careers_url: 7 }) === null) {
    pass('apple.detect() treats a non-string careers_url as missing');
  } else {
    fail('apple.detect() should treat a non-string careers_url as missing');
  }

  if (typeof provider.fetch === 'function') pass('apple.fetch() is callable');
  else fail('apple.fetch() is not a function');

  // Following a redirect lets a compromised host bounce the scanner to an
  // internal address and have the response parsed as job data.
  // ── behaviour, not source greps: every assertion below drives fetch() ──────
  // One page of Apple's SSR hydration blob, built the way the live page embeds
  // it: a JSON string literal inside JSON.parse("...").
  const hydration = (rows, totalRecords) => {
    const blob = JSON.stringify({ loaderData: { search: { searchResults: rows, totalRecords } } });
    return `<!doctype html><script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(blob)});</script>`;
  };
  const row = (id, title) => ({
    id,
    postingTitle: title,
    transformedPostingTitle: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    locations: [{ name: 'Cupertino, California, United States' }],
    postDateInGMT: '2026-09-10T00:00:00Z',
    team: { teamCode: 'OPMFG-BPM' },
  });

  /** Recording ctx: every request and its options are kept for assertions. */
  const recordingCtx = (respond, extra = {}) => {
    const calls = [];
    const fetchText = async (url, opts = {}) => {
      const call = { url, opts, n: calls.length };
      calls.push(call);
      return respond(call);
    };
    return { calls, ctx: { transport: 'http', sleep: async () => {}, fetchText, fetchJson: async () => { throw new Error('apple must not call fetchJson'); }, ...extra } };
  };
  const ENTRY = { name: 'Apple', careers_url: 'https://jobs.apple.com/en-us/search', apple: { queries: ['corporate strategy'], teams: [] } };

  // Parse: a realistic page yields literal field values, not just "some jobs".
  {
    const { ctx, calls } = recordingCtx(() => hydration([row('200613455', 'Business Process Re-Engineering Manager')], 1));
    const jobs = await provider.fetch(ENTRY, ctx);
    const j = jobs[0];
    j && jobs.length === 1
      && j.title === 'Business Process Re-Engineering Manager'
      && j.url === 'https://jobs.apple.com/en-us/details/200613455/business-process-re-engineering-manager?team=OPMFG-BPM'
      && j.company === 'Apple'
      && j.location === 'Cupertino, California, United States'
      && j.externalId === '200613455'
      && j.postedAt === Date.parse('2026-09-10T00:00:00Z')
      ? pass('apple.fetch() maps title/url/company/location/externalId/postedAt from the hydration blob')
      : fail(`apple.fetch() mapping: ${JSON.stringify(jobs)}`);
    calls.every((c) => c.opts?.redirect === 'error')
      ? pass('apple.fetch() passes redirect:"error" on every recorded request')
      : fail(`apple redirect opts: ${JSON.stringify(calls.map((c) => c.opts))}`);
    calls.every((c) => !Object.keys(c.opts?.headers || {}).some((h) => h.toLowerCase() === 'user-agent'))
      ? pass('apple.fetch() sets no provider User-Agent — _http.mjs supplies the shared identifying one')
      : fail(`apple sent its own UA: ${JSON.stringify(calls.map((c) => c.opts?.headers))}`);
  }

  // Location shapes from the live search page. A city carries its country in a
  // separate field, and a filter that names a country sees only the joined string.
  {
    let id = 200613456;
    const located = (locations) => ({ ...row(String(id++), 'Engineer'), locations });
    const city = { name: 'Cupertino', countryName: 'United States of America', level: 5 };
    const { ctx } = recordingCtx(() => hydration([
      located([city]),
      located([{ name: 'United States', countryName: 'United States of America', level: 1 }]),
      located([{ name: 'Turkiye', countryName: 'Türkiye', level: 1 }]),
      located([{ name: "St. John's Town Center", countryName: 'United States of America', level: 6 }]),
      located([city, { name: 'London', countryName: 'United Kingdom', level: 5 }, city]),
      located([{ name: 'Cupertino' }]),
    ], 6));
    const places = (await provider.fetch(ENTRY, ctx)).map((j) => j.location);
    JSON.stringify(places) === JSON.stringify([
      'Cupertino, United States of America',
      'United States',
      'Turkiye',
      "St. John's Town Center, United States of America",
      'Cupertino, United States of America; London, United Kingdom',
      'Cupertino',
    ])
      ? pass('apple.fetch() joins a city to its country and leaves a country entry alone')
      : fail(`apple location strings: ${JSON.stringify(places)}`);

    // A name that is not a string reaches the location as it did before the
    // join, instead of throwing on includes() and failing the whole page.
    const { ctx: oddCtx } = recordingCtx(() => hydration([
      located([{ name: 42, countryName: 'United States of America', level: 5 }]),
      located([{ name: 'Austin', countryName: 7, level: 5 }]),
      located([city]),
    ], 3));
    let odd;
    try { odd = (await provider.fetch(ENTRY, oddCtx)).map((j) => j.location); } catch (e) { odd = `threw: ${e.message}`; }
    JSON.stringify(odd) === JSON.stringify(['42', 'Austin', 'Cupertino, United States of America'])
      ? pass('apple.fetch() passes a non-string location name or country through without joining')
      : fail(`apple non-string location fields: ${JSON.stringify(odd)}`);

    const usOnly = buildLocationFilter({ always_allow: ['United States', 'USA'], allow: ['United States', 'USA'] });
    usOnly('Cupertino, United States of America') && !usOnly('London, United Kingdom')
      ? pass('apple locations pass the US allow-list onboarding writes')
      : fail('apple locations and the US allow-list disagree');
    !usOnly('Cupertino')
      ? pass('the allow-list really does refuse a bare city, which is why the country is joined')
      : fail('a bare city passes the US allow-list, so this test no longer proves the fix');
  }

  // The detail URL is built from host-supplied strings: each segment is encoded,
  // and a posting whose segment cannot be encoded is dropped, not the board.
  {
    const slashed = { ...row('300000001', 'Strategy Lead'), transformedPostingTitle: 'strategy/lead?x#y' };
    const surrogate = { ...row('300000002', 'Ops Lead'), transformedPostingTitle: 'ops-\uD800-lead' };
    const plain = row('300000003', 'Finance Lead');
    const { ctx } = recordingCtx(() => hydration([slashed, surrogate, plain], 3));
    const jobs = await provider.fetch(ENTRY, ctx);
    const byId = Object.fromEntries(jobs.map((j) => [j.externalId, j.url]));
    byId['300000001'] === 'https://jobs.apple.com/en-us/details/300000001/strategy%2Flead%3Fx%23y?team=OPMFG-BPM'
      ? pass('apple.fetch() encodes the title segment, so "/", "?" and "#" cannot restructure the URL')
      : fail(`apple slashed slug: ${byId['300000001']}`);
    !('300000002' in byId) && byId['300000003'] && jobs.length === 2
      ? pass('apple.fetch() drops a posting whose segment cannot be URI-encoded and keeps the rest')
      : fail(`apple surrogate handling: ${JSON.stringify(byId)}`);
  }

  // Probe: verify-portals sets ctx.maxPages, which must cost exactly one request
  // across every query and team axis, not one per axis.
  {
    const { ctx, calls } = recordingCtx(() => hydration(Array.from({ length: 20 }, (_, i) => row(String(i), `Role ${i}`)), 999));
    await provider.fetch({ ...ENTRY, apple: { queries: ['a', 'b', 'c'], teams: ['t1', 't2'] } }, { ...ctx, maxPages: 1 });
    calls.length === 1
      ? pass('apple.fetch() honours ctx.maxPages: one request for the whole probe')
      : fail(`apple probe made ${calls.length} requests: ${JSON.stringify(calls.map((c) => c.url))}`);
  }

  // Probe errors must propagate unwrapped, or verify-portals reads its own
  // request-budget sentinel as a dead board.
  {
    class ProbeBudget extends Error {}
    const { ctx } = recordingCtx(() => { throw new ProbeBudget('budget'); });
    let caught = null;
    await provider.fetch(ENTRY, { ...ctx, maxPages: 1 }).catch((e) => { caught = e; });
    caught instanceof ProbeBudget
      ? pass('apple.fetch() propagates a probe fetch rejection unwrapped')
      : fail(`apple probe swallowed the rejection: ${caught && caught.constructor.name}`);
  }

  // During a real scan the opposite holds: one failing axis must not cost the
  // postings the other axes already produced.
  {
    const { ctx, calls } = recordingCtx((call) => {
      if (call.url.includes('q=alpha') || call.url.includes('search=alpha')) throw new Error('HTTP 500');
      return hydration([row('9', 'Kept Role')], 1);
    });
    const jobs = await provider.fetch({ ...ENTRY, apple: { queries: ['alpha', 'beta'], teams: [] } }, ctx);
    jobs.length === 1 && jobs[0].title === 'Kept Role' && calls.length >= 2 && jobs.truncated?.reason === 'fetch-error'
      ? pass('apple.fetch() keeps other axes when one search fails during a scan, and reports the board partly read')
      : fail(`apple scan recall: ${JSON.stringify(jobs)} in ${calls.length} requests`);
  }

  // A layout change must be loud. Returning [] would read as "no matching roles"
  // forever, which is how a dead provider hides.
  {
    const { ctx } = recordingCtx(() => '<!doctype html><p>no blob here</p>');
    let msg = '';
    await provider.fetch(ENTRY, ctx).catch((e) => { msg = e.message; });
    /hydration blob/.test(msg)
      ? pass('apple.fetch() throws a descriptive error when the hydration blob is gone')
      : fail(`apple missing-blob error was ${JSON.stringify(msg)}`);
  }

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // no page cap. The old default read 2 pages (40 postings) per search and
  // clamped max_pages at 50; these boards are far bigger.
  {
    const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
    const board = (TOTAL) => (call) => {
      const page = Number(new URL(call.url).searchParams.get('page'));
      const n = Math.max(0, Math.min(20, TOTAL - (page - 1) * 20));
      return hydration(Array.from({ length: n }, (_, i) => row(String((page - 1) * 20 + i), `R${(page - 1) * 20 + i}`)), TOTAL);
    };
    const quiet = async (fn) => {
      const logged = [];
      const orig = console.error;
      console.error = (...a) => logged.push(a.join(' '));
      try { return { result: await fn(), logged }; } finally { console.error = orig; }
    };
    // 5,010 postings = 251 pages (125x the old default, 5x the old 50-page clamp), read whole.
    let { ctx, calls } = recordingCtx(board(5010));
    let { result: jobs, logged } = await quiet(() => provider.fetch(ENTRY, ctx));
    jobs.length === 5010 && new Set(jobs.map((j) => j.url)).size === 5010 && calls.length === 251 && logged.length === 0 && !boardTruncation(jobs)
      ? pass('apple.fetch() reads a 5,010-posting search whole (251 pages) and ends on the short page, silently')
      : fail(`apple big board: ${jobs.length} jobs, ${calls.length} requests, logged ${JSON.stringify(logged)}, t=${JSON.stringify(boardTruncation(jobs))}`);
    // An exact page multiple ends on the following empty page (one extra request).
    ({ ctx, calls } = recordingCtx(board(5000)));
    ({ result: jobs } = await quiet(() => provider.fetch(ENTRY, ctx)));
    jobs.length === 5000 && calls.length === 251 && !boardTruncation(jobs)
      ? pass('apple.fetch() reads an exact-page-multiple board whole, ending on the empty page')
      : fail(`apple exact multiple: ${jobs.length} jobs, ${calls.length} requests`);
    // A board that re-serves the same page forever ends on the page of seen postings,
    // and is partial while Apple still reports more.
    ({ ctx, calls } = recordingCtx(() => hydration(Array.from({ length: 20 }, (_, i) => row(String(i), `R${i}`)), 100000)));
    ({ result: jobs } = await quiet(() => provider.fetch(ENTRY, ctx)));
    jobs.length === 20 && calls.length === 2 && boardTruncation(jobs)?.reason === 'repeated-page'
      ? pass('apple.fetch() ends a walk on a page of already-seen postings (an endless re-served page), reported partial')
      : fail(`apple re-served page: ${jobs.length} jobs, ${calls.length} requests`);
    // max_pages on the entry is an explicit sample: honoured and reported (entry-limit).
    ({ ctx, calls } = recordingCtx(board(5010)));
    ({ result: jobs, logged } = await quiet(() => provider.fetch({ ...ENTRY, max_pages: 3 }, ctx)));
    const t = boardTruncation(jobs);
    calls.length === 3 && jobs.length === 60 && t?.reason === 'entry-limit' && logged.some((l) => /Apple partly read \(entry-limit/.test(l))
      ? pass('apple.fetch() entry max_pages is a reported partial read (entry-limit), never silent')
      : fail(`apple entry max_pages: ${calls.length} requests, ${jobs.length} jobs, t=${JSON.stringify(t)}, logged ${JSON.stringify(logged)}`);
    // A health probe (ctx.maxPages: 1) reads one page, silently.
    ({ ctx, calls } = recordingCtx(board(5010)));
    ({ result: jobs, logged } = await quiet(() => provider.fetch(ENTRY, { ...ctx, maxPages: 1 })));
    calls.length === 1 && jobs.length === 20 && logged.length === 0 && !boardTruncation(jobs)
      ? pass('apple.fetch() probe (ctx.maxPages: 1) is one request, silent, untagged')
      : fail(`apple probe: ${calls.length} requests, ${jobs.length} jobs, logged ${JSON.stringify(logged)}`);
    // A later page that fails keeps what was read and reports fetch-error.
    ({ ctx, calls } = recordingCtx((call) => { if (new URL(call.url).searchParams.get('page') === '3') throw new Error('HTTP 500'); return board(5010)(call); }));
    ({ result: jobs, logged } = await quiet(() => provider.fetch(ENTRY, ctx)));
    jobs.length === 40 && boardTruncation(jobs)?.reason === 'fetch-error' && logged.some((l) => /stopped "corporate strategy" at page 3/.test(l))
      ? pass('apple.fetch() keeps the pages read before a later-page failure and reports fetch-error')
      : fail(`apple later-page failure: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, logged ${JSON.stringify(logged)}`);
    // A changed page shape on a later page keeps what was read, named for what it is.
    ({ ctx } = recordingCtx((call) => (call.n === 1 ? '<!doctype html><p>no blob</p>' : board(5010)(call))));
    ({ result: jobs, logged } = await quiet(() => provider.fetch(ENTRY, ctx)));
    jobs.length === 20 && boardTruncation(jobs)?.reason === 'malformed-page' && logged.some((l) => /hydration blob/.test(l))
      ? pass('apple.fetch() keeps the pages read before a changed page shape and reports malformed-page')
      : fail(`apple later-page shape change: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, logged ${JSON.stringify(logged)}`);
    // Every axis failing on its first page is an outage, not an empty board.
    ({ ctx } = recordingCtx(() => { throw new Error('HTTP 503'); }));
    let msg = '';
    await quiet(() => provider.fetch({ ...ENTRY, apple: { queries: ['a', 'b'], teams: [] } }, ctx).catch((e) => { msg = e.message; }));
    msg === 'HTTP 503'
      ? pass('apple.fetch() throws when every search fails on its first page')
      : fail(`apple total outage: ${JSON.stringify(msg)}`);
  }

  // Pages after the first are paced through ctx.sleep.
  {
    let slept = 0;
    const { ctx } = recordingCtx((call) => {
      const page = Number(new URL(call.url).searchParams.get('page'));
      return hydration(Array.from({ length: page < 3 ? 20 : 5 }, (_, i) => row(`${page}-${i}`, `R${page}-${i}`)), 45);
    }, { sleep: async () => { slept++; } });
    await provider.fetch(ENTRY, ctx);
    slept === 2
      ? pass('apple.fetch() paces pages after the first (2 sleeps across 3 pages)')
      : fail(`apple paced ${slept} times across 3 pages`);
  }

  // Empty vs broken (providers/ADDING_A_PROVIDER.md §2): a present-and-empty
  // searchResults is a real "no matches"; an absent or wrong-typed one is a
  // changed payload and must throw, or the provider reads as 0 roles forever.
  {
    const page = (search) => `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify({ loaderData: { search } }))});</script>`;
    const U = 'https://jobs.apple.com/en-us/search?page=1';
    // A malformed id (an object) drops that row only; it never throws the page.
    let odd;
    try {
      odd = mod.parseSearchPage(page({ searchResults: [
        { id: { toString: null }, postingTitle: 'Bad id' },
        { id: '200555', postingTitle: 'Analyst', locations: [] },
      ], totalRecords: 2 }), U, 'Apple');
    } catch (e) { odd = e; }
    !(odd instanceof Error) && odd.jobs.length === 1 && odd.rows.length === 2
      ? pass('apple.parseSearchPage() skips a row with a malformed id instead of throwing the page')
      : fail(`apple malformed id: ${odd instanceof Error ? odd.message : JSON.stringify(odd)}`);
    const empty = mod.parseSearchPage(page({ searchResults: [], totalRecords: 0 }), U, 'Apple');
    empty.jobs.length === 0 && empty.rowCount === 0
      ? pass('apple.parseSearchPage() returns no jobs for a present-and-empty searchResults')
      : fail(`apple empty page: ${JSON.stringify(empty)}`);
    const { ctx } = recordingCtx(() => page({ searchResults: [], totalRecords: 0 }));
    const viaFetch = await provider.fetch(ENTRY, ctx);
    Array.isArray(viaFetch) && viaFetch.length === 0
      ? pass('apple.fetch() returns [] for a well-formed page with no matches')
      : fail(`apple.fetch() empty page: ${JSON.stringify(viaFetch)}`);
    for (const [label, search] of [
      ['missing', { totalRecords: 0 }],
      ['null', { searchResults: null, totalRecords: 0 }],
      ['an object', { searchResults: {}, totalRecords: 0 }],
      ['a string', { searchResults: 'x', totalRecords: 0 }],
    ]) {
      let msg = '';
      try { mod.parseSearchPage(page(search), U, 'Apple'); } catch (e) { msg = e.message; }
      /searchResults .* not an array/.test(msg) && msg.includes(U)
        ? pass(`apple.parseSearchPage() throws, naming the page, when searchResults is ${label}`)
        : fail(`apple searchResults ${label}: ${JSON.stringify(msg)}`);
    }
  }

  // No default search: with no queries and no teams the entry throws a clear
  // configuration error instead of searching one user's built-in keywords.
  for (const apple of [undefined, {}, { queries: [], teams: [] }, { queries: ['  '] }]) {
    const { ctx, calls } = recordingCtx(() => hydration([], 0));
    let msg = '';
    await provider.fetch({ name: 'Apple', careers_url: 'https://jobs.apple.com/en-us/search', ...(apple ? { apple } : {}) }, ctx).catch((e) => { msg = e.message; });
    /needs a non-empty apple\.queries or apple\.teams/.test(msg) && calls.length === 0
      ? pass(`apple.fetch() rejects ${JSON.stringify(apple ?? null)} with a clear message and no request`)
      : fail(`apple no-config ${JSON.stringify(apple ?? null)}: msg=${JSON.stringify(msg)} requests=${calls.length}`);
  }
  {
    const { ctx, calls } = recordingCtx(() => hydration([row('7', 'Team Role')], 1));
    const jobs = await provider.fetch({ ...ENTRY, apple: { teams: ['business-process-management-OPMFG-BPM'] } }, ctx);
    jobs.length === 1 && calls.length === 1 && calls[0].url.includes('team=business-process-management-OPMFG-BPM') && !calls[0].url.includes('search=')
      ? pass('apple.fetch() runs a teams-only entry with no text search')
      : fail(`apple teams-only: ${JSON.stringify(calls.map((c) => c.url))}`);
  }

  // apple.sort picks the order of text searches. Unset keeps relevance, and a
  // team axis carries no sort either way.
  for (const [sort, expected] of [[undefined, 'relevance'], ['relevance', 'relevance'], ['newest', 'newest']]) {
    const { ctx, calls } = recordingCtx(() => hydration([row('8', 'Sorted Role')], 1));
    await provider.fetch({ ...ENTRY, apple: { queries: ['a'], teams: ['t1'], ...(sort ? { sort } : {}) } }, ctx);
    const sorts = calls.map((c) => new URL(c.url).searchParams.get('sort'));
    JSON.stringify(sorts) === JSON.stringify([expected, null])
      ? pass(`apple.fetch() with sort=${sort ?? 'unset'} searches queries by ${expected} and leaves teams unsorted`)
      : fail(`apple sort=${sort}: ${JSON.stringify(calls.map((c) => c.url))}`);
  }
  for (const sort of ['date', 'Newest', '', 1]) {
    const { ctx, calls } = recordingCtx(() => hydration([], 0));
    let msg = '';
    await provider.fetch({ ...ENTRY, apple: { queries: ['a'], sort } }, ctx).catch((e) => { msg = e.message; });
    /apple\.sort .* expected "relevance" or "newest"/.test(msg) && calls.length === 0
      ? pass(`apple.fetch() rejects sort=${JSON.stringify(sort)} before any request`)
      : fail(`apple bad sort ${JSON.stringify(sort)}: msg=${JSON.stringify(msg)} requests=${calls.length}`);
  }

  // Apple's `type` label: a PIPE row gets a tentative note, a REQ row and a row
  // without the field get none. Every row is kept either way, and the note
  // reaches the pipeline entry through scan.mjs's own formatter.
  {
    const NOTE = 'Apple labels this posting PIPE: it may be a talent pipeline, not a specific opening';
    const { ctx } = recordingCtx(() => hydration([
      { ...row('200682978-2114', 'International Commercial Lead'), type: 'PIPE' },
      { ...row('200613455', 'Business Process Re-Engineering Manager'), type: 'REQ' },
      row('200600001', 'Untyped Role'),
    ], 3));
    const jobs = await provider.fetch(ENTRY, ctx);
    const byId = Object.fromEntries(jobs.map((j) => [j.externalId, j]));
    const pipe = byId['200682978-2114'];
    const req = byId['200613455'];
    const untyped = byId['200600001'];
    jobs.length === 3 && pipe?.note === NOTE
      ? pass('apple.fetch() notes a posting Apple labels PIPE, and keeps it')
      : fail(`apple PIPE note: ${JSON.stringify(jobs)}`);
    req && untyped && !('note' in req) && !('note' in untyped)
      ? pass('apple.fetch() sets no note on a REQ posting or one without a type')
      : fail(`apple REQ/untyped note: ${JSON.stringify([req, untyped])}`);

    const { formatPipelineOffer } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const pipeLine = pipe ? formatPipelineOffer(pipe) : '';
    const reqLine = req ? formatPipelineOffer(req) : '';
    pipeLine.endsWith(`| posted: 2026-09-10 | note: ${NOTE}`) && reqLine.endsWith('| posted: 2026-09-10')
      ? pass('apple PIPE note reaches the pipeline entry as `| note: …`; a REQ entry has no note segment')
      : fail(`apple pipeline lines: ${JSON.stringify([pipeLine, reqLine])}`);
  }

} catch (e) {
  fail(`apple provider tests crashed: ${e.message}`);
}
