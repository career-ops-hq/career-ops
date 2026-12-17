// tests/providers/getro.test.mjs — direct provider-contract tests.
// Getro boards are addressed by a numeric collection id. It can be set
// explicitly (`getro_collection`) or auto-resolved from `careers_url`'s own
// __NEXT_DATA__ blob. `careers_url` is locally-authored portals.yml config
// (not external/untrusted input), so only an https check applies — no host
// allowlist. Also covers the redirect:'error' guard, ctx.maxPages/max_pages
// clamping, the age-cutoff pagination bound, and malformed-payload tolerance.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — getro');

try {
  const getro = (await import(pathToFileURL(join(ROOT, 'providers/getro.mjs')).href)).default;
  const { extractCollectionId } = await import(pathToFileURL(join(ROOT, 'providers/getro.mjs')).href);

  if (getro.id === 'getro') pass('getro.id is "getro"');
  else fail(`getro.id is ${JSON.stringify(getro.id)}`);

  const okEntry = { name: 'ExampleVC', careers_url: 'https://jobs.examplevc.example', getro_collection: 4283 };

  const getHit = getro.detect(okEntry);
  if (getHit && getHit.url === 'https://api.getro.com/api/v2/collections/4283/search/jobs') pass('getro.detect() claims an explicit collection');
  else fail(`getro.detect() returned ${JSON.stringify(getHit)}`);

  if (getro.detect({ name: 'X', careers_url: 'https://jobs.examplevc.example' }) === null) {
    pass('getro.detect() returns null without an explicit getro_collection (auto-resolve entries opt in via provider: getro instead)');
  } else {
    fail('getro.detect() should not report a hit without getro_collection');
  }

  // Injection-ish / non-numeric collection ids are rejected (the id is interpolated into the API URL).
  let getroRejected = true;
  for (const bad of ['abc', '4283; DROP', '../evil', '4283/../../x', '', '0']) {
    if (getro.detect({ name: 'X', careers_url: 'https://jobs.examplevc.example', getro_collection: bad }) !== null) {
      fail(`getro.detect() should reject a bad collection id: ${JSON.stringify(bad)}`);
      getroRejected = false;
    }
  }
  if (getroRejected) pass('getro.detect() rejects non-numeric / all-zero collection ids');

  // A non-https careers_url is rejected — needed to build a valid referer origin.
  let getroNonHttpsThrew = false;
  try {
    await getro.fetch({ name: 'Plaintext', careers_url: 'http://jobs.examplevc.example', getro_collection: 4283 }, {
      fetchJson: async () => { throw new Error('should not reach here'); },
    });
  } catch (e) { getroNonHttpsThrew = /https/.test(e.message); }
  if (getroNonHttpsThrew) pass('getro.fetch() rejects a non-https careers_url before fetching');
  else fail('getro.fetch() should reject a non-https careers_url');

  // extractCollectionId() parses network.id out of a __NEXT_DATA__ blob.
  const nextDataHtml = '<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"network":{"id":9911}}}}</script></html>';
  if (extractCollectionId(nextDataHtml) === '9911') pass('extractCollectionId() reads network.id from __NEXT_DATA__');
  else fail(`extractCollectionId() returned ${JSON.stringify(extractCollectionId(nextDataHtml))}`);
  if (extractCollectionId('<html>no next data here</html>') === null) pass('extractCollectionId() returns null when __NEXT_DATA__ is missing');
  else fail('extractCollectionId() should return null on a missing __NEXT_DATA__ blob');
  if (extractCollectionId('<script id="__NEXT_DATA__" type="application/json">not json</script>') === null) {
    pass('extractCollectionId() returns null on malformed JSON');
  } else {
    fail('extractCollectionId() should return null on malformed JSON');
  }

  // Attribute order/whitespace/extra attributes (e.g. a CSP nonce) shouldn't
  // matter — only the id attribute is load-bearing for the match.
  const reorderedNextDataHtml = '<html><script type="application/json" nonce="abc123" id="__NEXT_DATA__">{"props":{"pageProps":{"network":{"id":9911}}}}</script></html>';
  if (extractCollectionId(reorderedNextDataHtml) === '9911') pass('extractCollectionId() tolerates reordered/extra script attributes');
  else fail(`extractCollectionId() with reordered attributes returned ${JSON.stringify(extractCollectionId(reorderedNextDataHtml))}`);

  // Single quotes and spaced-out `id = '...'` are valid HTML too.
  const singleQuoteNextDataHtml = "<html><script id = '__NEXT_DATA__' type='application/json'>{\"props\":{\"pageProps\":{\"network\":{\"id\":9911}}}}</script></html>";
  if (extractCollectionId(singleQuoteNextDataHtml) === '9911') pass('extractCollectionId() tolerates single-quoted / spaced id attribute');
  else fail(`extractCollectionId() with single quotes returned ${JSON.stringify(extractCollectionId(singleQuoteNextDataHtml))}`);

  // A `data-id="__NEXT_DATA__"` attribute must NOT false-match a real `id`
  // attribute — the two are unrelated, and a naive \b-based match fires on
  // the "-"→"i" transition inside "data-id".
  const dataIdOnlyHtml = '<html><script data-id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"network":{"id":9911}}}}</script></html>';
  if (extractCollectionId(dataIdOnlyHtml) === null) pass('extractCollectionId() does not false-match a data-id attribute');
  else fail(`extractCollectionId() should return null for data-id-only, got ${JSON.stringify(extractCollectionId(dataIdOnlyHtml))}`);

  // fetch() auto-resolves collection_id from careers_url when getro_collection is absent.
  let fetchTextUrl = null;
  const autoJobs = await getro.fetch({ name: 'Auto Fund', careers_url: 'https://careers.examplevc.example/jobs' }, {
    fetchText: async (url) => { fetchTextUrl = url; return nextDataHtml; },
    fetchJson: async (url) => {
      if (url !== 'https://api.getro.com/api/v2/collections/9911/search/jobs') throw new Error(`unexpected collection in URL: ${url}`);
      return { results: { count: 1, jobs: [{ title: 'PM', url: 'https://careers.examplevc.example/x', organization: { name: 'Acme' } }] } };
    },
  });
  if (fetchTextUrl === 'https://careers.examplevc.example/jobs') pass('getro.fetch() auto-resolves collection_id by fetching careers_url');
  else fail(`getro.fetch() fetched careers_url = ${JSON.stringify(fetchTextUrl)}`);
  if (autoJobs.length === 1 && autoJobs[0].company === 'Acme') pass('getro.fetch() (auto-resolve) normalizes a job row');
  else fail(`getro.fetch() (auto-resolve) row = ${JSON.stringify(autoJobs[0])}`);

  // An explicit getro_collection override skips the careers_url fetch entirely.
  let overrideFetchTextCalled = false;
  await getro.fetch(okEntry, {
    fetchText: async () => { overrideFetchTextCalled = true; return nextDataHtml; },
    fetchJson: async () => ({ results: { count: 0, jobs: [] } }),
  });
  if (!overrideFetchTextCalled) pass('getro.fetch() skips the careers_url fetch when getro_collection is set');
  else fail('getro.fetch() should not fetch careers_url when getro_collection already resolves the id');

  // The auto-resolve careers_url fetch is retried too — a single request that
  // ran BEFORE pagination even started used to have no retry at all, so one
  // DNS/TLS/connection blip on it failed the whole board with zero pages fetched.
  let getroCollectionResolveAttempts = 0;
  const getroResolveRecovered = await getro.fetch({ name: 'Flaky Fund', careers_url: 'https://careers.examplevc.example/jobs' }, {
    sleep: async () => {},
    fetchText: async () => {
      getroCollectionResolveAttempts++;
      if (getroCollectionResolveAttempts < 3) throw new Error('fetch failed');
      return nextDataHtml;
    },
    fetchJson: async () => ({ results: { count: 1, jobs: [{ title: 'Recovered', url: 'https://careers.examplevc.example/x', organization: { name: 'Acme' } }] } }),
  });
  if (getroCollectionResolveAttempts === 3 && getroResolveRecovered.length === 1) {
    pass(`getro.fetch() retries the collection_id auto-resolve fetch and recovers (${getroCollectionResolveAttempts} attempts)`);
  } else {
    fail(`getro.fetch() collection_id resolve retry: ${getroCollectionResolveAttempts} attempts, ${getroResolveRecovered.length} jobs`);
  }

  // A missing/unresolvable __NEXT_DATA__ blob fails closed with an actionable message.
  let unresolvedThrew = false;
  try {
    await getro.fetch({ name: 'Broken Fund', careers_url: 'https://careers.example.com/jobs' }, {
      fetchText: async () => '<html>no next data</html>',
      fetchJson: async () => { throw new Error('should not reach the search API'); },
    });
  } catch (e) { unresolvedThrew = /could not resolve collection_id/.test(e.message); }
  if (unresolvedThrew) pass('getro.fetch() throws an actionable error when collection_id cannot be resolved');
  else fail('getro.fetch() should throw when __NEXT_DATA__ has no network.id');

  // ctx.idCache — the collection id is kept per board host between scans.
  const memCache = (initial = {}) => {
    const values = new Map(Object.entries(initial));
    return { values, get: (k) => values.get(k), set: (k, v) => values.set(k, v), delete: (k) => values.delete(k) };
  };
  const searchOnly = (id) => async (url) => {
    if (url !== `https://api.getro.com/api/v2/collections/${id}/search/jobs`) throw new Error(`unexpected collection in URL: ${url}`);
    return { results: { count: 0, jobs: [] } };
  };
  const autoEntry = { name: 'Auto Fund', careers_url: 'https://Careers.ExampleVC.example/jobs' };

  const hitCache = memCache({ 'careers.examplevc.example': { id: '5555', checkedAt: new Date().toISOString() } });
  let hitPageCalls = 0;
  await getro.fetch(autoEntry, { idCache: hitCache, fetchText: async () => { hitPageCalls++; return nextDataHtml; }, fetchJson: searchOnly('5555') });
  if (hitPageCalls === 0) pass('getro.fetch() uses a cached collection id (keyed by the lower-cased board host) without reading the board page');
  else fail(`getro.fetch() cache hit still read the board page ${hitPageCalls} time(s)`);

  const missCache = memCache();
  await getro.fetch(autoEntry, { idCache: missCache, fetchText: async () => nextDataHtml, fetchJson: searchOnly('9911') });
  const storedCollection = missCache.values.get('careers.examplevc.example');
  if (storedCollection?.id === '9911' && Number.isFinite(Date.parse(storedCollection.checkedAt))) pass('getro.fetch() stores a resolved collection id as { id, checkedAt }');
  else fail(`getro.fetch() cache miss stored ${JSON.stringify(storedCollection)}`);

  const oldCheck = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const pageGoneCache = memCache({ 'careers.examplevc.example': { id: '5555', checkedAt: oldCheck } });
  let pageGoneSearchUrl = null;
  await getro.fetch(autoEntry, {
    idCache: pageGoneCache,
    fetchText: async () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); },
    fetchJson: async (url) => { pageGoneSearchUrl = url; return { results: { count: 0, jobs: [] } }; },
  });
  if (pageGoneSearchUrl?.includes('/collections/5555/') && pageGoneCache.values.get('careers.examplevc.example')?.id === '5555') {
    pass('getro.fetch() keeps a cached collection id when the recheck of the board page fails, even with 404');
  } else {
    fail(`getro.fetch() failed recheck wrong: search=${pageGoneSearchUrl}, cached=${JSON.stringify(pageGoneCache.values.get('careers.examplevc.example'))}`);
  }

  const apiGoneCache = memCache({ 'careers.examplevc.example': { id: '5555', checkedAt: new Date().toISOString() } });
  let apiGoneError = null;
  try {
    await getro.fetch(autoEntry, {
      idCache: apiGoneCache,
      fetchJson: async () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); },
    });
  } catch (err) {
    apiGoneError = err;
  }
  if (apiGoneError?.status === 404 && !apiGoneCache.values.has('careers.examplevc.example')) {
    pass('getro.fetch() drops the cached collection id when the search API answers 404, and still throws');
  } else {
    fail(`getro.fetch() API 404 wrong: error=${apiGoneError?.status}, cached=${apiGoneCache.values.has('careers.examplevc.example')}`);
  }

  const overrideCache = memCache({ 'jobs.examplevc.example': { id: '5555', checkedAt: new Date().toISOString() } });
  await getro.fetch(okEntry, { idCache: overrideCache, fetchJson: searchOnly('4283') });
  if (overrideCache.values.get('jobs.examplevc.example').id === '5555') pass('getro.fetch() lets getro_collection win over a cached id and leaves the cache alone');
  else fail('getro.fetch() should not touch the cache when getro_collection is set');

  // fetch() passes redirect:'error' and a referer derived from careers_url.
  let getroOpts = null;
  const getroJobs = await getro.fetch(okEntry, {
    fetchJson: async (_url, opts) => {
      getroOpts = opts;
      // No created_at → undated job is kept ("missing = pass"), so this test is
      // robust against the rolling 90-day pagination cutoff.
      return { results: { count: 1, jobs: [{ title: 'Principal', url: 'https://jobs.examplevc.example/x', organization: { name: 'Acme' }, locations: ['Zurich'] }] } };
    },
  });
  if (getroOpts?.redirect === 'error') pass('getro.fetch() passes redirect:"error"');
  else fail(`getro.fetch() should pass redirect:"error", got ${JSON.stringify(getroOpts)}`);
  if (getroOpts?.headers?.referer === 'https://jobs.examplevc.example/') pass('getro.fetch() sends a referer derived from careers_url');
  else fail(`getro.fetch() referer header = ${JSON.stringify(getroOpts?.headers?.referer)}`);
  if (getroJobs.length === 1 && getroJobs[0].company === 'Acme' && getroJobs[0].location === 'Zurich') pass('getro.fetch() normalizes a job row');
  else fail(`getro.fetch() row = ${JSON.stringify(getroJobs[0])}`);

  // Multiple locations are joined, and a "Remote" tag is appended from work_mode.
  const getroLocations = await getro.fetch(okEntry, {
    fetchJson: async () => ({
      results: { count: 1, jobs: [{ title: 'Eng', url: 'https://jobs.examplevc.example/loc', organization: { name: 'Acme' }, locations: ['Zurich', 'Bern'], work_mode: 'remote' }] },
    }),
  });
  if (getroLocations[0]?.location === 'Zurich, Bern, Remote') pass('getro.fetch() joins multiple locations and appends a Remote tag from work_mode');
  else fail(`getro.fetch() location = ${JSON.stringify(getroLocations[0]?.location)}`);

  // workplaceType comes from work_mode ("remote" | "on_site"); anything else leaves it unset.
  const getroModes = await getro.fetch(okEntry, {
    fetchJson: async () => ({
      results: {
        count: 4,
        jobs: ['remote', 'on_site', 'flexible', null].map((work_mode, i) => ({ title: `Eng ${i}`, url: `https://jobs.examplevc.example/wm${i}`, organization: { name: 'Acme' }, locations: ['Zurich'], work_mode })),
      },
    }),
  });
  if (getroModes[0]?.workplaceType === 'remote')
    pass('getro.fetch() sets workplaceType remote from work_mode "remote"');
  else fail(`getro.fetch() workplaceType = ${JSON.stringify(getroModes.map((j) => j.workplaceType))}`);
  if (getroModes.length === 4 && getroModes.slice(1).every((j) => j && !('workplaceType' in j)))
    pass('getro.fetch() leaves workplaceType unset for on_site, an unknown or a null work_mode');
  else fail(`getro.fetch() other work_mode = ${JSON.stringify(getroModes.slice(1).map((j) => j.workplaceType))}`);

  // Salary is extracted from the cents fields when the compensation_period is annual.
  const getroSalary = await getro.fetch(okEntry, {
    fetchJson: async () => ({
      results: {
        count: 1,
        jobs: [{
          title: 'VP Eng', url: 'https://jobs.examplevc.example/sal', organization: { name: 'Acme' },
          compensation_amount_min_cents: 12_000_000, compensation_amount_max_cents: 15_000_000,
          compensation_currency: 'EUR', compensation_period: 'year',
        }],
      },
    }),
  });
  if (getroSalary[0]?.salary?.min === 120_000 && getroSalary[0]?.salary?.max === 150_000 && getroSalary[0]?.salary?.currency === 'EUR') {
    pass('getro.fetch() extracts an annual salary range from the cents fields');
  } else {
    fail(`getro.fetch() salary = ${JSON.stringify(getroSalary[0]?.salary)}`);
  }
  const getroHourly = await getro.fetch(okEntry, {
    fetchJson: async () => ({
      results: { count: 1, jobs: [{ title: 'Contractor', url: 'https://jobs.examplevc.example/hr', organization: { name: 'Acme' }, compensation_amount_min_cents: 5000, compensation_period: 'hour' }] },
    }),
  });
  if (getroHourly[0]?.salary === undefined) pass('getro.fetch() ignores a non-annual compensation_period');
  else fail(`getro.fetch() should omit salary for compensation_period="hour", got ${JSON.stringify(getroHourly[0]?.salary)}`);

  // created_at arrives as Unix seconds; postedAt must be milliseconds.
  const getroDated = await getro.fetch(okEntry, {
    fetchJson: async () => ({
      results: { count: 1, jobs: [{ title: 'Recent', url: 'https://jobs.examplevc.example/y', organization: { name: 'Acme' }, created_at: 1_900_000_000 }] },
    }),
  });
  if (getroDated[0]?.postedAt === 1_900_000_000_000) pass('getro.fetch() converts created_at Unix seconds to epoch ms');
  else fail(`getro.fetch() postedAt = ${JSON.stringify(getroDated[0]?.postedAt)}`);

  // No page cap (old: 40 pages by default, 1500 at most): a 32,000-posting board
  // (1,600 full pages, past the old hard cap) is read whole and ends on its empty page.
  {
    const errs = [];
    const origErr = console.error;
    console.error = (...a) => errs.push(a.join(' '));
    let getroPages = 0;
    let big;
    try {
      big = await getro.fetch(okEntry, {
        sleep: async () => {},
        fetchJson: async (_url, opts) => {
          getroPages++;
          const { page } = JSON.parse(opts.body);
          const n = Math.max(0, Math.min(20, 32000 - page * 20));
          return { results: { count: 32000, jobs: Array.from({ length: n }, (_, i) => ({ id: page * 20 + i, title: 'T', url: `https://jobs.examplevc.example/${page * 20 + i}`, organization: { name: 'Acme' } })) } };
        },
      });
    } finally { console.error = origErr; }
    if (getroPages === 1601 && big.length === 32000 && new Set(big.map((j) => j.url)).size === 32000 && big.truncated === undefined && errs.length === 0) pass('getro.fetch() reads a 32,000-posting board whole (past the old 1500-page hard cap), no warning');
    else fail(`getro.fetch() big board: ${getroPages} pages, ${big?.length} jobs, ${JSON.stringify(big?.truncated)}, ${JSON.stringify(errs)}`);
  }

  // The same url listed once per location stays several listings (downstream dedup's job).
  {
    const multi = await getro.fetch(okEntry, {
      fetchJson: async () => ({ results: { count: 2, jobs: [
        { id: 1, title: 'Eng', url: 'https://jobs.examplevc.example/same', organization: { name: 'Acme' }, locations: ['Zurich'] },
        { id: 2, title: 'Eng', url: 'https://jobs.examplevc.example/same', organization: { name: 'Acme' }, locations: ['Bern'] },
      ] } }),
    });
    if (multi.length === 2 && multi.every((j) => !('_key' in j))) pass('getro.fetch() keeps per-location listings of one url and strips its internal key');
    else fail(`getro.fetch() per-location listings: ${JSON.stringify(multi)}`);
  }

  // ctx.maxPages (the portal health probe passes 1) bounds the walk, silently.
  let getroProbePages = 0;
  const getroProbe = await getro.fetch(okEntry, {
    maxPages: 1,
    fetchJson: async () => {
      getroProbePages++;
      return { results: { count: 100, jobs: Array.from({ length: 20 }, (_, i) => ({ title: 'T', url: `https://jobs.examplevc.example/p${getroProbePages}-${i}`, organization: { name: 'Acme' } })) } };
    },
  });
  if (getroProbePages === 1 && getroProbe.truncated === undefined) pass('getro.fetch() honors ctx.maxPages as a silent health-probe bound');
  else fail(`getro.fetch() made ${getroProbePages} requests despite ctx.maxPages=1`);

  // Postings older than getro_max_age_days stop the walk (newest-first pagination bound).
  const staleCreatedAt = Math.floor((Date.now() - 200 * 86_400_000) / 1000);
  let getroAgePages = 0;
  const getroAged = await getro.fetch({ ...okEntry, getro_max_age_days: 90 }, {
    fetchJson: async () => {
      getroAgePages++;
      return { results: { count: 100, jobs: [{ title: 'Stale', url: `https://jobs.examplevc.example/s${getroAgePages}`, organization: { name: 'Acme' }, created_at: staleCreatedAt }] } };
    },
  });
  if (getroAged.length === 0 && getroAgePages === 1) pass('getro.fetch() stops pagination once postings cross getro_max_age_days');
  else fail(`getro.fetch() age-cutoff handling: ${getroAgePages} pages, ${getroAged.length} jobs kept`);

  // A board can pin `featured` postings above the newest-first order. An old pin
  // is dropped, but it must not stop the walk: the pages after it are still new.
  const freshCreatedAt = Math.floor((Date.now() - 2 * 86_400_000) / 1000);
  const row = (id, createdAt, featured = false) => ({ title: id, url: `https://jobs.examplevc.example/${id}`, organization: { name: 'Acme' }, created_at: createdAt, featured });
  // Pages are full (20 rows) so only the age cutoff can end the walk.
  const pad = (rows, tag) => [...rows, ...Array.from({ length: 20 - rows.length }, (_, i) => row(`${tag}-fill${i}`, freshCreatedAt))];
  const pinnedPages = [
    pad([row('pin-fresh', freshCreatedAt, true), row('pin-old', staleCreatedAt, true), row('a', freshCreatedAt)], 'p0'),
    pad([row('b', freshCreatedAt)], 'p1'),
    // Full as well, so the age cutoff (not a short page) is what stops before page 4.
    pad([row('c', staleCreatedAt), row('d', freshCreatedAt)], 'p2'),
    [row('never-read', freshCreatedAt)],
  ];
  let pinnedCalls = 0;
  const pinned = await getro.fetch({ ...okEntry, getro_max_age_days: 90 }, {
    fetchJson: async () => {
      const jobs = pinnedPages[pinnedCalls++] || [];
      return { results: { count: 80, jobs } };
    },
  });
  const pinnedTitles = pinned.map((j) => j.title).filter((t) => !t.includes('-fill')).join(',');
  if (pinnedCalls === 3 && pinnedTitles === 'pin-fresh,a,b,d') {
    pass('getro.fetch() drops an old featured pin without stopping the walk, and still stops at an old posting in order');
  } else {
    fail(`getro.fetch() featured pin: ${pinnedCalls} pages, kept ${pinnedTitles}`);
  }

  // An entry max_pages is an explicit sample, reported partial (entry-limit).
  // Undated rows, so the age cutoff never applies unless a case dates them.
  // `count: undefined` leaves the board's count out of the response; `lastPageRows`
  // shortens the last page; `failPage` makes that page throw.
  const capRun = async (entryExtra, { count, pages, maxPages, lastPageCreatedAt, lastPageRows = 20, failPage } = {}) => {
    const warnings = [];
    const origError = console.error;
    console.error = (m) => warnings.push(String(m));
    let calls = 0;
    let jobsOut = [];
    try {
      jobsOut = await getro.fetch({ ...okEntry, ...entryExtra }, {
        ...(maxPages ? { maxPages } : {}),
        sleep: async () => {},
        fetchJson: async (_url, opts) => {
          calls++;
          // The page index from the request body, not the call count, so a retry
          // of a failed page asks for that page again.
          const p = JSON.parse(opts.body).page;
          if (p === failPage) throw new Error(`page ${p} blew up`);
          const withCount = (jobs) => ({ results: { ...(count === undefined ? {} : { count }), jobs } });
          if (p >= pages) return withCount([]);
          const rows = p === pages - 1 ? lastPageRows : 20;
          return withCount(Array.from({ length: rows }, (_, i) => ({
            title: `t${p}-${i}`, url: `https://jobs.examplevc.example/cap-${p}-${i}`, organization: { name: 'Acme' },
            ...(p === pages - 1 && lastPageCreatedAt ? { created_at: lastPageCreatedAt } : {}),
          })));
        },
      });
    } finally {
      console.error = origError;
    }
    return { calls, jobs: jobsOut.length, truncated: jobsOut.truncated, warnings, capWarnings: warnings.filter((w) => w.includes('partly read')) };
  };

  const capHit = await capRun({ max_pages: 2 }, { count: 100, pages: 5 });
  if (capHit.calls === 2 && capHit.capWarnings.length === 1
      && capHit.capWarnings[0].includes('ExampleVC partly read (entry-limit, 40 of 100)')) {
    pass('getro.fetch() reports, naming the entry, when max_pages ends the walk');
  } else {
    fail(`getro.fetch() entry-limit warning: ${capHit.calls} pages, warnings ${JSON.stringify(capHit.capWarnings)}`);
  }
  if (capHit.truncated?.reason === 'entry-limit' && capHit.truncated.fetched === 40) pass('getro.fetch() marks the board entry-limit when max_pages ends the walk');
  else fail(`getro.fetch() entry limit: truncated = ${JSON.stringify(capHit.truncated)}`);

  // A board that exactly fills max_pages is still reported: "exactly full" and
  // "more" cannot be told apart without another request.
  const capExact = await capRun({ max_pages: 2 }, { count: 40, pages: 2 });
  if (capExact.calls === 2 && capExact.truncated?.reason === 'entry-limit') pass('getro.fetch() reports a board that exactly fills max_pages as entry-limit');
  else fail(`getro.fetch() exact fill: ${capExact.calls} calls, ${JSON.stringify(capExact.truncated)}`);

  const capProbe = await capRun({ max_pages: 2 }, { count: 100, pages: 5, maxPages: 1 });
  const capAged = await capRun({ max_pages: 2, getro_max_age_days: 90 }, { count: 100, pages: 2, lastPageCreatedAt: staleCreatedAt });
  if (capProbe.capWarnings.length === 0 && capAged.capWarnings.length === 0 && capProbe.truncated === undefined && capAged.truncated === undefined) {
    pass('getro.fetch() leaves the board unmarked when a ctx.maxPages probe cuts it or the age cutoff ends it');
  } else {
    fail(`getro.fetch() unwarned stops were marked: probe ${JSON.stringify(capProbe.truncated)}, aged ${JSON.stringify(capAged.truncated)}`);
  }

  // A short last page means the board ended there, even when the count is
  // missing or claims more; a count never ends the walk on its own.
  const capShortNoCount = await capRun({}, { count: undefined, pages: 2, lastPageRows: 15 });
  const capShortOverCount = await capRun({}, { count: 100, pages: 2, lastPageRows: 15 });
  const capUnderCount = await capRun({}, { count: 10, pages: 4 });
  const capFullNoCount = await capRun({ max_pages: 2 }, { count: undefined, pages: 5 });
  if (capShortNoCount.calls === 2 && capShortNoCount.truncated === undefined
      && capShortOverCount.calls === 2 && capShortOverCount.truncated === undefined
      && capUnderCount.calls === 5 && capUnderCount.jobs === 80 && capUnderCount.truncated === undefined
      && capFullNoCount.capWarnings.length === 1 && capFullNoCount.capWarnings[0].includes('(entry-limit, 40 read)')) {
    pass('getro.fetch() ends on a short last page with or without a count, never on the count, and still reports an entry limit with no count');
  } else {
    fail(`getro.fetch() short last page: no count ${capShortNoCount.calls}, count 100 ${capShortOverCount.calls}, under-count ${capUnderCount.calls}/${capUnderCount.jobs}, full with no count ${JSON.stringify(capFullNoCount.capWarnings)}`);
  }

  // A probe bound equal to the entry's limit is still the probe's, silent.
  const capProbeEqual = await capRun({ max_pages: 1 }, { count: 100, pages: 5, maxPages: 1 });
  // A later page failing ends the walk on the error, reported as fetch-error.
  const capFailLast = await capRun({ max_pages: 2 }, { count: 100, pages: 5, failPage: 1 });
  if (capProbeEqual.capWarnings.length === 0 && capProbeEqual.calls === 1 && capProbeEqual.truncated === undefined
      && capFailLast.jobs === 20 && capFailLast.truncated?.reason === 'fetch-error' && capFailLast.truncated.fetched === 20
      && capFailLast.warnings.some((w) => w.includes('truncated at page 2 of 5'))) {
    pass('getro.fetch() leaves a probe cut unmarked, and marks a failed later page fetch-error');
  } else {
    fail(`getro.fetch() probe=limit ${JSON.stringify(capProbeEqual.truncated)} (${capProbeEqual.calls} calls), failed page ${JSON.stringify(capFailLast.truncated)} ${JSON.stringify(capFailLast.warnings)}`);
  }

  // A transient failure (timeout/abort — no .status set, matching a real AbortError)
  // is retried and recovers transparently instead of truncating the board (#2506).
  let getroRetryAttempts = 0;
  const getroRecovered = await getro.fetch(okEntry, {
    sleep: async () => {},
    fetchJson: async () => {
      getroRetryAttempts++;
      if (getroRetryAttempts < 3) { const err = new Error('This operation was aborted'); throw err; }
      return { results: { count: 1, jobs: [{ title: 'Recovered', url: 'https://jobs.examplevc.example/r', organization: { name: 'Acme' } }] } };
    },
  });
  if (getroRetryAttempts === 3 && getroRecovered.length === 1) pass(`getro.fetch() retries a transient failure and recovers (${getroRetryAttempts} attempts)`);
  else fail(`getro.fetch() retry recovery: ${getroRetryAttempts} attempts, ${getroRecovered.length} jobs`);

  // Once retries are exhausted on the FIRST page, fetch() throws instead of
  // returning [] — a dead/unreachable board must not be misreported as "0
  // open roles" (same rule every other paginating provider in this codebase
  // follows: radancy.mjs, phenom.mjs, cryptocurrencyjobs.mjs, etc.). Non-Error
  // rejections (a promise can reject with anything) must not crash the catch
  // itself either.
  let getroFirstPageThrew = false;
  try {
    await getro.fetch(okEntry, { sleep: async () => {}, fetchJson: async () => { throw 'plain string rejection'; } });
  } catch (e) { getroFirstPageThrew = e.message === 'plain string rejection'; }
  if (getroFirstPageThrew) pass('getro.fetch() throws (not []) when the first page fails after exhausting retries, tolerating a non-Error rejection');
  else fail('getro.fetch() should throw when the first page fails, even on a non-Error rejection');

  // A LATER page failing after retries is a graceful, partial truncation —
  // the board is alive (page 0 proved it), so keep what was already fetched.
  const getroLaterPageFail = await getro.fetch(okEntry, {
    sleep: async () => {},
    fetchJson: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.page === 0) return { results: { count: 100, jobs: Array.from({ length: 20 }, (_, i) => ({ title: i === 0 ? 'First' : `F${i}`, url: `https://jobs.examplevc.example/f${i}`, organization: { name: 'Acme' } })) } };
      throw new Error('page 1 blew up');
    },
  });
  if (getroLaterPageFail.length === 20 && getroLaterPageFail[0].title === 'First' && getroLaterPageFail.truncated?.reason === 'fetch-error') {
    pass('getro.fetch() truncates gracefully (keeps page 0) when a LATER page fails after exhausting retries');
  } else {
    fail(`getro.fetch() later-page failure handling: ${JSON.stringify(getroLaterPageFail)}`);
  }

  // The truncation warning names the failed page in 1-based numbering, the pages
  // the walk planned to read, and the requests really made for that page.
  const truncationWarning = async (rejection) => {
    const warnings = [];
    const realConsoleError = console.error;
    console.error = (...args) => { warnings.push(args.join(' ')); };
    try {
      await getro.fetch(okEntry, {
        sleep: async () => {},
        fetchJson: async (_url, opts) => {
          const { page } = JSON.parse(opts.body);
          if (page === 0) return { results: { count: 100, jobs: Array.from({ length: 20 }, (_, i) => ({ title: i === 0 ? 'First' : `F${i}`, url: `https://jobs.examplevc.example/f${i}`, organization: { name: 'Acme' } })) } };
          throw rejection;
        },
      });
    } finally {
      console.error = realConsoleError;
    }
    return warnings.join('\n');
  };
  const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
  const retriedWarning = await truncationWarning(httpError(429));
  if (retriedWarning.includes('ExampleVC truncated at page 2 of 5 after 3 attempts (20 jobs): HTTP 429')) pass('getro.fetch() warning names the failed page, the planned pages and the attempts after a retried 429');
  else fail(`getro.fetch() retried truncation warning: ${retriedWarning}`);
  const notRetriedWarning = await truncationWarning(httpError(403));
  if (notRetriedWarning.includes('truncated at page 2 of 5 after 1 attempt (20 jobs): HTTP 403')) pass('getro.fetch() warning counts one attempt for a non-retryable failure');
  else fail(`getro.fetch() non-retried truncation warning: ${notRetriedWarning}`);
  const stringWarning = await truncationWarning('plain string rejection');
  if (stringWarning.includes('truncated at page 2 of 5 after an unknown number of attempts (20 jobs): plain string rejection')) pass('getro.fetch() warning says the attempts are unknown when a later page rejects with a non-object');
  else fail(`getro.fetch() string rejection truncation warning: ${stringWarning}`);

  // A payload with no results.jobs list is a failed page (malformed envelope),
  // never an empty board; a real empty list is an empty board.
  let malformedErr;
  try { await getro.fetch(okEntry, { fetchJson: async () => ({}) }); } catch (e) { malformedErr = e; }
  if (malformedErr && /could not be read/.test(malformedErr.message)) pass('getro.fetch() rejects a page-1 payload with no results.jobs list');
  else fail(`getro.fetch() malformed payload: ${malformedErr?.message ?? 'returned as an empty board'}`);
  const getroEmpty = await getro.fetch(okEntry, { fetchJson: async () => ({ results: { count: 0, jobs: [] } }) });
  if (Array.isArray(getroEmpty) && getroEmpty.length === 0) pass('getro.fetch() tolerates an empty payload');
  else fail(`getro.fetch() empty handling: ${JSON.stringify(getroEmpty)}`);

  // `getro_max_pages`, the older spelling of `max_pages`, is still an explicit,
  // reported sample, not dropped.
  {
    let pagesAsked = 0;
    const quietErr = console.error; console.error = () => {};
    let sampled;
    try {
      sampled = await getro.fetch({ ...okEntry, getro_max_pages: 1 }, { fetchJson: async () => { pagesAsked++; return { results: { count: 100, jobs: Array.from({ length: 20 }, (_, i) => ({ id: pagesAsked * 100 + i, title: 'T', url: `https://jobs.examplevc.example/a${pagesAsked}-${i}`, organization: { name: 'Acme' } })) } }; } });
    } finally { console.error = quietErr; }
    if (pagesAsked === 1 && sampled.length === 20 && sampled.truncated?.reason === 'entry-limit') pass('getro.fetch() honors getro_max_pages as a reported entry-limit sample');
    else fail(`getro.fetch() getro_max_pages: ${pagesAsked} pages, ${sampled?.length} jobs, ${JSON.stringify(sampled?.truncated)}`);
  }
} catch (e) {
  fail(`getro provider tests crashed: ${e.message}`);
}
