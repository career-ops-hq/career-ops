// tests/providers/epam.test.mjs — epam provider contract (careers.epam.com JSON search API).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — epam');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/epam.mjs')).href);
  const provider = mod.default;
  const { parseCountries, countryIds, buildSearchUrl, parseSearchPage } = mod;

  const SEARCH = 'https://careers.epam.com/api/jobs/v2/search/careers-i18n';
  const COUNTRIES = 'https://careers.epam.com/api/public/location/v1/countries?expand=full';
  const DE_ID = '4000000000000000001';
  const HU_ID = '4000000000000000002';

  // A search row as the API returns it (shape captured from the live API, values fictional).
  const row = (n, over = {}) => ({
    uid: `blt0000test${n}`,
    name: `Role ${n}`,
    locale: 'en-us',
    tenant: 'epamgdo',
    seo: { url: `/en/vacancy/role-${n}-blt0000test${n}_en` },
    city: [{ id: '1', name: 'Berlin', country: { id: DE_ID, name: 'Germany' } }],
    country: [{ id: DE_ID, name: 'Germany' }],
    vacancy_type: 'Hybrid',
    created_at: '2026-10-29T12:16:19.343Z',
    text: `Description of role ${n}.`,
    sd_requisition_id: null,
    ...over,
  });
  // `total` is the whole board's count, as the API reports it on every page.
  const page = (rows, total = rows.length) => ({ data: { total, jobs: rows, facets: {} } });
  const countriesBody = {
    results: [
      { id: DE_ID, name: 'Germany', iso_code: 'DE', type: 'Country' },
      { id: HU_ID, name: 'Hungary', iso_code: 'HU', type: 'Country' },
      { id: '4000000000000000003', name: 'UK', iso_code: 'GB', type: 'Country' },
    ],
  };
  const throwsWith = async (fn, re) => { try { await fn(); } catch (err) { return re.test(err.message); } return false; };

  if (provider.id === 'epam') pass('epam.id is "epam"');
  else fail(`epam.id is ${JSON.stringify(provider.id)}`);

  // ── detect(): none, careers.epam.com is a branded domain reached only with `provider: epam` ──
  if (provider.detect === undefined) pass('epam omits detect(): reachable only by an explicit provider: epam');
  else fail('epam must not define detect() (a branded domain is never matched by URL)');
  {
    const { loadProviders, resolveProvider } = await import(pathToFileURL(join(ROOT, 'providers', '_registry.mjs')).href);
    const providers = await loadProviders(join(ROOT, 'providers'));
    const url = 'https://careers.epam.com/en/jobs/germany';
    const viaUrl = resolveProvider({ name: 'Acme', careers_url: url, scan_method: 'websearch' }, providers);
    const viaId = resolveProvider({ name: 'Acme', careers_url: url, provider: 'epam' }, providers);
    if (viaUrl?.provider?.id !== 'epam' && viaId?.provider?.id === 'epam') pass('epam is selected by provider: epam and never claimed by the careers.epam.com URL alone');
    else fail(`epam registry resolution: url -> ${JSON.stringify(viaUrl)}, provider -> ${viaId?.provider?.id}`);
  }

  // ── parseCountries(): the entry's ISO codes ──
  if (JSON.stringify(parseCountries(undefined)) === '[]' && JSON.stringify(parseCountries({})) === '[]' && JSON.stringify(parseCountries({ countries: null })) === '[]') pass('epam.parseCountries: no countries means the whole board');
  else fail('epam.parseCountries: an absent countries key should give []');
  if (JSON.stringify(parseCountries({ countries: [' de', 'HU', 'DE'] })) === '["DE","HU"]' && JSON.stringify(parseCountries({ countries: 'gb' })) === '["GB"]') pass('epam.parseCountries trims, upper-cases and dedupes codes, and takes one code as a string');
  else fail(`epam.parseCountries = ${JSON.stringify(parseCountries({ countries: [' de', 'HU', 'DE'] }))}`);
  if (await throwsWith(() => parseCountries({ countries: ['Germany'] }), /two-letter ISO/)
    && await throwsWith(() => parseCountries({ countries: [42] }), /two-letter ISO/)
    && await throwsWith(() => parseCountries({ countries: { DE: true } }), /list of ISO/)) pass('epam.parseCountries throws on a country name, a non-string or a non-list');
  else fail('epam.parseCountries should throw on a bad country value');

  // ── countryIds(): ISO code → EPAM country id ──
  {
    const ids = countryIds(countriesBody, ['DE', 'GB']);
    if (ids.get('DE') === DE_ID && ids.get('GB') === '4000000000000000003' && ids.size === 2) pass('epam.countryIds maps ISO codes to EPAM country ids');
    else fail(`epam.countryIds = ${JSON.stringify([...ids])}`);
  }
  if (await throwsWith(() => countryIds(countriesBody, ['DE', 'XX']), /ISO code XX/)) pass('epam.countryIds throws for a code EPAM does not list');
  else fail('epam.countryIds should throw for an unknown code');
  if (await throwsWith(() => countryIds({ data: [] }, ['DE']), /expected results\[\], got: \[data\]/)
    && await throwsWith(() => countryIds('nope', ['DE']), /expected results\[\], got: \[string\]/)) pass('epam.countryIds throws, naming what it got, when results[] is missing');
  else fail('epam.countryIds should throw on an unexpected envelope');

  // ── buildSearchUrl() ──
  {
    const u = new URL(buildSearchUrl([DE_ID, HU_ID], 50));
    const p = u.searchParams;
    if (`${u.origin}${u.pathname}` === SEARCH && p.get('facets') === `country=${DE_ID},${HU_ID}` && p.get('from') === '50' && p.get('size') === '50'
      && p.get('lang').split(',').includes('en') && p.get('lang').split(',').includes('de') && !p.has('sortBy')) {
      pass('epam.buildSearchUrl sends the country facet, every posting language, the offset and no sortBy');
    } else fail(`epam.buildSearchUrl = ${u.href}`);
    if (!new URL(buildSearchUrl([], 0)).searchParams.has('facets')) pass('epam.buildSearchUrl sends no facet for the whole board');
    else fail('epam.buildSearchUrl should send no facet without countries');
  }

  // ── parseSearchPage(): normalization ──
  {
    const jobs = parseSearchPage(page([
      row(1, { city: [
        { name: 'Frankfurt', country: { name: 'Germany' } },
        { name: 'Berlin', country: { name: 'Germany' } },
        { name: 'Berlin', country: { name: 'Germany' } },
      ], sd_requisition_id: '1039316172' }),
      row(2, { name: '  Senior Financial Accountant (m/w/d)  ', locale: 'de-de', seo: { url: '/en/vacancy/senior-financial-accountant-m-w-d-blt0000test2_de' }, vacancy_type: 'Office', city: [], created_at: 'not a date', text: '' }),
      row(3, { vacancy_type: 'Remote', city: null, country: null, uid: 'not-a-uid' }),
    ]), 'Acme');
    const [a, b, c] = jobs;
    if (jobs.length === 3) pass('epam.parseSearchPage returns every usable row');
    else fail(`epam.parseSearchPage returned ${jobs.length}`);
    if (a?.url === 'https://careers.epam.com/en/vacancy/role-1-blt0000test1_en' && a.company === 'Acme' && a.title === 'Role 1') pass('epam job url is the site vacancy page; company is the entry name');
    else fail(`a = ${JSON.stringify(a)}`);
    if (a?.location === 'Frankfurt, Germany; Berlin, Germany' && JSON.stringify(a.locations) === '["Frankfurt, Germany","Berlin, Germany"]') pass('epam joins city and country, once per place');
    else fail(`a location = ${JSON.stringify(a?.location)} locations = ${JSON.stringify(a?.locations)}`);
    if (a?.workplaceType === 'hybrid' && b?.workplaceType === 'onsite' && c?.workplaceType === 'remote') pass('epam maps vacancy_type Hybrid / Office / Remote to workplaceType');
    else fail(`workplaceType = ${JSON.stringify(jobs.map((j) => j.workplaceType))}`);
    if (a?.postedAt === Date.UTC(2026, 9, 29, 12, 16, 19, 343) && !('postedAt' in b)) pass('epam reads created_at into postedAt and leaves a bad date off');
    else fail(`postedAt = ${JSON.stringify(jobs.map((j) => j.postedAt))}`);
    if (a?.description === 'Description of role 1.' && !('description' in b)) pass('epam takes the plain-text JD from the list payload, and sets none when it is empty');
    else fail(`description = ${JSON.stringify(jobs.map((j) => j.description))}`);
    if (a?.requisitionId === '1039316172' && !('requisitionId' in c)) pass('epam reads sd_requisition_id into requisitionId and leaves a null one off');
    else fail(`requisitionId = ${JSON.stringify(jobs.map((j) => j.requisitionId))}`);
    if (a?.language === 'en-us' && b?.language === 'de-de') pass('epam passes the posting locale through as language');
    else fail(`language = ${JSON.stringify(jobs.map((j) => j.language))}`);
    if (b?.title === 'Senior Financial Accountant (m/w/d)' && b.location === 'Germany' && b.url.endsWith('_de')) pass('epam trims the title and falls back to the country names when a row lists no city');
    else fail(`b = ${JSON.stringify(b)}`);
    if (c?.location === '' && !('locations' in c)) pass('epam row with no places gets an empty location and no locations key');
    else fail(`c = ${JSON.stringify(c)}`);
    const id = a?.listingIdentity;
    if (id?.ats_provider === 'epam' && id.board_slug === 'epam' && id.posting_id === 'blt0000test1' && Object.keys(id).length === 3 && !('listingIdentity' in c)) pass('epam returns the epam/epam/<uid> listingIdentity, and none for an unusable uid');
    else fail(`identity = ${JSON.stringify(jobs.map((j) => j.listingIdentity))}`);
  }

  // ── malformed rows are dropped, the rest stand ──
  {
    const messy = parseSearchPage(page([
      row(1),
      row(2, { name: '' }),
      row(3, { seo: { url: 'https://evil.example/en/vacancy/x' } }),
      row(4, { seo: { url: '/en/jobs/germany' } }),
      row(5, { seo: null }),
      null,
      'x',
    ]));
    if (messy.length === 1 && messy[0].title === 'Role 1' && messy[0].company === 'EPAM Systems') pass('epam drops rows with no title or no site vacancy path, and defaults the company');
    else fail(`messy = ${JSON.stringify(messy)}`);
  }

  // ── empty vs broken ──
  if (JSON.stringify(parseSearchPage(page([]))) === '[]') pass('epam: a present-and-empty data.jobs array is an empty board ([])');
  else fail('epam: an empty data.jobs array should return []');
  if (await throwsWith(() => parseSearchPage({ errors: [] }), /expected data\.jobs\[\], got: \[errors\]/)
    && await throwsWith(() => parseSearchPage({ data: { jobs: null, total: 0 } }), /got: \[jobs, total\]/)
    && await throwsWith(() => parseSearchPage({ data: { results: [] } }), /got: \[results\]/)
    && await throwsWith(() => parseSearchPage(''), /got: \[string\]/)) {
    pass('epam: a missing or wrong-typed data.jobs, or a non-object body, throws naming what it got');
  } else fail('epam: an unexpected search envelope should throw');

  // ── fetch() ──
  // `searchPages(from)` returns the rows for one offset; `failOn` maps a 0-based search call to an HTTP status;
  // `total` is the whole-board count every page reports (default: larger than any board walked here).
  const makeCtx = ({ searchPages = () => [row(1)], failOn = {}, countries = countriesBody, maxPages, idCache, total = 100000 } = {}) => {
    const state = { search: [], countries: 0, sleeps: 0, ctx: null };
    state.ctx = {
      sleep: async () => { state.sleeps++; },
      fetchJson: async (url, opts = {}) => {
        // Every request, probe and retry included, must refuse redirects.
        if (opts.redirect !== 'error') throw new Error(`epam request without redirect: 'error' (${url})`);
        if (url === COUNTRIES) { state.countries++; return countries; }
        if (!url.startsWith(`${SEARCH}?`)) throw new Error(`epam requested an unexpected url ${url}`);
        const n = state.search.length;
        state.search.push(url);
        if (failOn[n] !== undefined) {
          const err = new Error(`HTTP ${failOn[n]}`);
          /** @type {any} */ (err).status = failOn[n];
          throw err;
        }
        return page(searchPages(Number(new URL(url).searchParams.get('from'))), total);
      },
      fetchText: async () => { throw new Error('epam must not call fetchText'); },
    };
    if (maxPages !== undefined) state.ctx.maxPages = maxPages;
    if (idCache !== undefined) state.ctx.idCache = idCache;
    return state;
  };
  const fullPage = (from) => Array.from({ length: 50 }, (_, i) => row(from + i));
  const captureStderr = async (fn) => {
    const orig = console.error;
    const lines = [];
    console.error = (...a) => { lines.push(a.join(' ')); };
    try { return { result: await fn(), lines }; } finally { console.error = orig; }
  };

  // Country filter: one countries request, then the search with the resolved ids.
  {
    const s = makeCtx();
    const out = await provider.fetch({ name: 'Acme', careers_url: 'https://careers.epam.com/en/jobs/hungary', epam: { countries: ['DE', 'HU'] } }, s.ctx);
    const facets = new URL(s.search[0]).searchParams.get('facets');
    if (s.countries === 1 && s.search.length === 1 && facets === `country=${DE_ID},${HU_ID}` && out.length === 1) pass('epam.fetch() resolves the countries in one request and filters the search by their ids, not by careers_url');
    else fail(`epam country fetch: ${s.countries} countries requests, searches ${JSON.stringify(s.search)}`);
  }
  // No countries: no countries request, no facet.
  {
    const s = makeCtx();
    await provider.fetch({ name: 'Acme' }, s.ctx);
    if (s.countries === 0 && !new URL(s.search[0]).searchParams.has('facets')) pass('epam.fetch() without countries reads the whole board with no countries request');
    else fail(`epam whole board: ${s.countries} countries requests, search ${s.search[0]}`);
  }
  // A cached country id is used without the countries request; a fresh one is stored.
  {
    const store = new Map([['country:DE', { id: DE_ID, checkedAt: new Date().toISOString() }]]);
    const idCache = { get: (k) => store.get(k), set: (k, v) => store.set(k, v), delete: (k) => store.delete(k) };
    const cached = makeCtx({ idCache });
    await provider.fetch({ name: 'Acme', epam: { countries: ['DE'] } }, cached.ctx);
    const fresh = makeCtx({ idCache });
    await provider.fetch({ name: 'Acme', epam: { countries: ['DE', 'HU'] } }, fresh.ctx);
    if (cached.countries === 0 && fresh.countries === 1 && store.get('country:HU')?.id === HU_ID) pass('epam.fetch() uses a cached country id and caches a newly resolved one');
    else fail(`epam idCache: ${cached.countries} / ${fresh.countries} countries requests, store ${JSON.stringify([...store])}`);
  }
  // A config error fails before any request; an unknown code fails after the countries request, before any search.
  {
    const bad = makeCtx();
    const badThrew = await throwsWith(() => provider.fetch({ name: 'Acme', epam: { countries: ['Germany'] } }, bad.ctx), /two-letter ISO/);
    if (badThrew && bad.countries === 0 && bad.search.length === 0) pass('epam.fetch() rejects a bad country value before any request');
    else fail(`epam bad config: threw=${badThrew}, ${bad.countries} countries requests, ${bad.search.length} searches`);
    const unknown = makeCtx();
    const unknownThrew = await throwsWith(() => provider.fetch({ name: 'Acme', epam: { countries: ['XX'] } }, unknown.ctx), /ISO code XX/);
    if (unknownThrew && unknown.search.length === 0) pass('epam.fetch() fails on an unknown country code instead of reading the whole board');
    else fail(`epam unknown code: threw=${unknownThrew}, ${unknown.search.length} searches`);
  }

  // Pagination: stops on the first short page, pauses between pages only.
  {
    const s = makeCtx({ searchPages: (from) => (from === 0 ? fullPage(0) : [row(50), row(51)]) });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme' }, s.ctx));
    const froms = s.search.map((u) => new URL(u).searchParams.get('from'));
    if (JSON.stringify(froms) === '["0","50"]' && run.result.length === 52 && run.lines.length === 0 && run.result.truncated === undefined) pass('epam.fetch() pages by 50 and stops on the first short page');
    else fail(`epam pagination: froms ${JSON.stringify(froms)}, ${run.result.length} jobs, stderr ${JSON.stringify(run.lines)}`);
    if (s.sleeps === 1) pass('epam.fetch() pauses between pages, not before the first');
    else fail(`epam slept ${s.sleeps} times for 2 pages`);
  }
  // The stop counts the rows the source returned, not the rows that parsed.
  {
    const s = makeCtx({ searchPages: (from) => (from === 0 ? [...fullPage(0).slice(0, 49), row(99, { name: '' })] : [row(50)]) });
    const out = await provider.fetch({ name: 'Acme' }, s.ctx);
    if (s.search.length === 2 && out.length === 50) pass('epam.fetch() keeps paging after a full page with one malformed row');
    else fail(`epam malformed-row page: ${s.search.length} searches, ${out.length} jobs`);
  }
  // Pagination ends only on proof (providers/_paginate.mjs): no page cap.
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
  // (a) 6,020 postings = 120 full pages + a short one: past the old 100-page default; and
  // 12,010 postings = 240 full pages + 1 row: past the old 200-page hard cap.
  for (const size of [6020, 12010]) {
    const s = makeCtx({ searchPages: (from) => Array.from({ length: Math.max(0, Math.min(50, size - from)) }, (_, i) => row(from + i)), total: size });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme' }, s.ctx));
    const pages = Math.ceil(size / 50);
    if (run.result.length === size && new Set(run.result.map((j) => j.url)).size === size && s.search.length === pages && run.lines.length === 0 && !boardTruncation(run.result)) {
      pass(`epam: a ${size}-posting board (${pages} pages, past the old 100-page default / 200-page cap) is read whole, silently`);
    } else fail(`epam big board ${size}: ${run.result.length} jobs, ${s.search.length} searches, t=${JSON.stringify(boardTruncation(run.result))}, stderr ${JSON.stringify(run.lines)}`);
  }
  // A board that ends exactly on a full page costs one more (empty) request and is complete.
  {
    const s = makeCtx({ searchPages: (from) => (from < 100 ? fullPage(from) : []), total: 100 });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme' }, s.ctx));
    if (run.result.length === 100 && s.search.length === 3 && !boardTruncation(run.result) && run.lines.length === 0) pass('epam: a board ending on a full page ends on the next (empty) page, complete');
    else fail(`epam exact-multiple: ${run.result.length} jobs, ${s.search.length} searches`);
  }
  // A server ignoring `from` ends on the repeated page, not a cap.
  {
    const s = makeCtx({ searchPages: () => fullPage(0) });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme' }, s.ctx));
    if (run.result.length === 50 && s.search.length === 2 && boardTruncation(run.result)?.reason === 'repeated-page') pass('epam: a server ignoring the offset ends on the repeated page, reported partial while total says more');
    else fail(`epam repeated page: ${run.result.length} jobs, ${s.search.length} searches`);
  }
  // (c) The entry's own max_pages on a full board: an explicit sample, reported (entry-limit).
  {
    const s = makeCtx({ searchPages: fullPage });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme', max_pages: 3 }, s.ctx));
    if (s.search.length === 3 && run.result.length === 150 && run.lines.some((l) => /Acme partly read \(entry-limit/.test(l)) && run.result.truncated?.reason === 'entry-limit' && run.result.truncated.fetched === 150) {
      pass('epam: entry max_pages stops a full board there and is reported partial (entry-limit)');
    } else fail(`epam entry limit: ${s.search.length} searches, truncated=${JSON.stringify(run.result.truncated)}, stderr ${JSON.stringify(run.lines)}`);
  }
  // A short page at the entry's limit is a complete board.
  {
    const s = makeCtx({ searchPages: (from) => (from === 0 ? fullPage(0) : [row(50)]) });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme', max_pages: 2 }, s.ctx));
    if (s.search.length === 2 && run.lines.length === 0 && run.result.truncated === undefined) pass('epam: a short page at max_pages is a complete board, not a truncation');
    else fail(`epam short-at-limit: truncated=${JSON.stringify(run.result.truncated)}, stderr ${JSON.stringify(run.lines)}`);
  }
  // A full page at the entry's limit is reported, whatever `total` says: a total is never proof of the end.
  for (const total of [50, 51, 49, '50']) {
    const s = makeCtx({ searchPages: fullPage, total });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme', max_pages: 1 }, s.ctx));
    if (run.result.length === 50 && run.result.truncated?.reason === 'entry-limit') pass(`epam: a full page at max_pages 1 with total ${JSON.stringify(total)} is reported entry-limit`);
    else fail(`epam total ${JSON.stringify(total)}: truncated=${JSON.stringify(run.result.truncated)}`);
  }
  // A transient 503 is retried; a later page that keeps failing keeps the earlier pages.
  {
    const flaky = makeCtx({ failOn: { 0: 503 } });
    const out = await provider.fetch({ name: 'Acme' }, flaky.ctx);
    if (flaky.search.length === 2 && out.length === 1) pass('epam: a 503 on a page is retried');
    else fail(`epam flaky: ${flaky.search.length} searches, ${out.length} jobs`);

    const later = makeCtx({ searchPages: fullPage, failOn: { 1: 404 } });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme', max_pages: 5 }, later.ctx));
    if (run.result.length === 50 && run.lines.some((l) => l.includes('truncated at page 2')) && !run.lines.some((l) => l.includes('raise max_pages')) && run.result.truncated?.reason === 'fetch-error') {
      pass('epam: a failed later page keeps earlier pages, warns without blaming max_pages and marks fetch-error');
    } else fail(`epam later failure: ${run.result.length} jobs, truncated=${JSON.stringify(run.result.truncated)}, stderr ${JSON.stringify(run.lines)}`);

    const first = makeCtx({ failOn: { 0: 404 } });
    if (await throwsWith(() => provider.fetch({ name: 'Acme' }, first.ctx), /HTTP 404/)) pass('epam: a failed first page throws instead of returning []');
    else fail('epam: a failed first page should throw');
  }

  // Probe: exactly one list request, nothing warned or marked, a rejection propagates unwrapped.
  {
    const s = makeCtx({ searchPages: fullPage, maxPages: 1 });
    const run = await captureStderr(() => provider.fetch({ name: 'Acme', max_pages: 1 }, s.ctx));
    if (s.search.length === 1 && run.result.length === 50 && run.lines.length === 0 && run.result.truncated === undefined) pass('epam: (b) ctx.maxPages: 1 makes exactly one list request and warns nothing');
    else fail(`epam probe: ${s.search.length} searches, truncated=${JSON.stringify(run.result.truncated)}, stderr ${JSON.stringify(run.lines)}`);

    const sentinel = new Error('budget reached');
    let caught;
    try {
      await provider.fetch({ name: 'Acme' }, { maxPages: 2, sleep: async () => {}, fetchJson: async (url) => {
        if (new URL(url).searchParams.get('from') !== '0') throw sentinel;
        return page(fullPage(0));
      } });
    } catch (err) { caught = err; }
    if (caught === sentinel) pass('epam: under ctx.maxPages a page rejection propagates unwrapped');
    else fail(`epam probe rejection came back as ${caught === undefined ? 'no error' : caught?.message}`);
  }

  // The same posting reached at a second URL is one listing (listingIdentity dedup).
  {
    const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const [first] = parseSearchPage(page([row(1)]));
    const moved = { ...first, url: 'https://careers.epam.com/ua/vacancy/role-1-blt0000test1_en' };
    const seen = new Set();
    markOfferSeen(first, seen);
    if (isOfferSeen(moved, seen)) pass('epam: the same posting under another site locale URL is already seen');
    else fail('epam: same uid at a second URL should be one listing');
    // Control: without listingIdentity the URL dedup alone treats the second URL as new.
    const { listingIdentity: _id, ...bareFirst } = first;
    const { listingIdentity: _id2, ...bareMoved } = moved;
    const urlOnly = new Set();
    markOfferSeen(bareFirst, urlOnly);
    if (!isOfferSeen(bareMoved, urlOnly)) pass('epam: the second URL is new to URL dedup alone, so the identity is what matches it');
    else fail('epam: the second URL is already deduped by URL; the identity test proves nothing');
  }
  {
    // Progress keys follow the parser's UID rule (providers/_paginate.mjs rowId):
    // an object uid with a throwing toString never reaches String(), and blank
    // uids do not mask distinct postings on consecutive full pages.
    const evil = { toString: null };
    const s1 = makeCtx({ searchPages: (from) => (from === 0 ? [row(1, { uid: evil }), ...Array.from({ length: 49 }, (_, i) => row(i + 2))] : []), total: 50 });
    const r1 = await captureStderr(() => provider.fetch({ name: 'Acme' }, s1.ctx));
    if (r1.result.length === 50) pass('epam: an object uid does not fail the page (no String() on it)');
    else fail(`epam object uid: ${r1.result.length} jobs`);
    const s2 = makeCtx({ searchPages: (from) => (from < 100 ? Array.from({ length: 50 }, (_, i) => row(from + i, { uid: '' })) : []), total: 100 });
    const r2 = await captureStderr(() => provider.fetch({ name: 'Acme' }, s2.ctx));
    if (r2.result.length === 100 && s2.search.length === 3) pass('epam: blank uids fall back to the posting path, so distinct full pages are not read as repeats');
    else fail(`epam blank uid: ${r2.result.length} jobs, ${s2.search.length} searches`);
  }
} catch (err) {
  fail(`epam test crashed: ${err.stack || err.message}`);
}
