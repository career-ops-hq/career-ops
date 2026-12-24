// tests/providers/google.test.mjs — google provider contract.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — google');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/google.mjs')).href);
  const provider = mod.default;
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
  const PAGE_SIZE = 20; // must match providers/google.mjs

  if (provider.id === 'google') pass('google.id is "google"');
  else fail(`google.id is ${JSON.stringify(provider.id)}`);

  if (provider.detect({ name: 'X' }) === null) pass('google.detect() returns null with no config');
  else fail('google.detect() should return null with no config');

  if (provider.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('google.detect() ignores careers_url — config key only');
  } else {
    fail('google.detect() should not fire on careers_url alone');
  }

  if (typeof provider.fetch === 'function') pass('google.fetch() is callable');
  else fail('google.fetch() is not a function');

  // A ctx whose fetchText answers per URL. `respond(call)` returns the HTML for
  // that request; `call.url` carries the query string (q, page). redirect:'error'
  // is recorded so the robots/SSRF guard can be asserted. A no-op sleep keeps
  // pacing and retry backoff instant.
  const recordingCtx = (respond) => {
    const calls = [];
    const fetchText = async (url, opts = {}) => { const call = { url, opts, n: calls.length }; calls.push(call); return respond(call); };
    return { calls, ctx: { transport: 'http', sleep: async () => {}, fetchText, fetchJson: async () => { throw new Error('google must not call fetchJson'); } } };
  };
  // Run `fn` with console.error captured; returns the lines it logged.
  const captureErrors = async (fn) => {
    const real = console.error;
    const lines = [];
    console.error = (...args) => lines.push(args.join(' '));
    try { await fn(); } finally { console.error = real; }
    return lines;
  };
  // page= of a recorded request URL (null on page 1, which omits the param).
  const pageOf = (url) => new URLSearchParams(url.split('?')[1] || '').get('page');
  const qOf = (url) => new URLSearchParams(url.split('?')[1] || '').get('q');
  // A bare-link results page (no card markup -> slug title + entry name).
  const link = (id, slug = 'role') => `<a href="/about/careers/applications/jobs/results/${id}-${slug}">x</a>`;
  const linkPage = (ids) => `<!doctype html>${ids.map((id) => link(id)).join('\n')}`;
  // A full page of PAGE_SIZE distinct ids starting at `start`.
  const fullPageIds = (start) => Array.from({ length: PAGE_SIZE }, (_, i) => String(start + i));

  const ENTRY = { name: 'Google', google: { queries: ['business strategy', 'corporate development'], location: 'United States' } };
  const RESULTS_HTML = linkPage(['123456789', '987654321']); // short page -> one request per query

  // ── request shape: sort_by=date, redirect guard, page= only past page 1 ──
  {
    const { ctx, calls } = recordingCtx(() => RESULTS_HTML);
    const jobs = await provider.fetch(ENTRY, ctx);

    calls.every((c) => /[?&]sort_by=date\b/.test(c.url))
      ? pass('google.fetch() asks for the newest postings (sort_by=date) on every request')
      : fail(`google URLs missing sort_by=date: ${calls.map((c) => c.url).join(' ')}`);

    calls.every((c) => c.opts?.redirect === 'error')
      ? pass('google.fetch() passes redirect:"error" on every request')
      : fail(`google redirect opts: ${JSON.stringify(calls.map((c) => c.opts))}`);

    // Each query here is a short page (2 links < PAGE_SIZE), so the walk stops
    // after page 1 and page 1 never carries the page= parameter.
    calls.length === 2 && calls.every((c) => pageOf(c.url) === null)
      ? pass('google.fetch() makes one request per query on a short page, and page 1 omits page=')
      : fail(`google short-page requests: ${calls.map((c) => c.url).join(' ')}`);

    const j = jobs.find((x) => x.externalId === '123456789');
    j && j.title === 'Role'
      && j.url === 'https://www.google.com/about/careers/applications/jobs/results/123456789-role'
      && j.company === 'Google'
      ? pass('google.fetch() falls back to the slug title and entry name for a bare link with no card markup')
      : fail(`google mapping: ${JSON.stringify(jobs)}`);
  }

  // ── pagination: walks pages, 1-based page= from page 2, dedups, stops short ──
  {
    const query = (url) => {
      const page = Number(pageOf(url) || '1');
      if (page === 1) return linkPage(fullPageIds(100));          // 20 cards
      if (page === 2) return linkPage(fullPageIds(200));          // 20 cards
      if (page === 3) return linkPage(['300', '301', '302']);     // short -> last
      return linkPage([]); // never reached
    };
    const { ctx, calls } = recordingCtx((c) => query(c.url));
    const jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] }, max_pages: 10 }, ctx);

    calls.map((c) => pageOf(c.url) ?? 'none').join(',') === 'none,2,3'
      ? pass('google.fetch() walks pages, omitting page= on page 1 and sending the 1-based number after it')
      : fail(`google page sequence: ${calls.map((c) => pageOf(c.url) ?? 'none')}`);
    jobs.length === PAGE_SIZE * 2 + 3 && new Set(jobs.map((j) => j.externalId)).size === jobs.length
      ? pass('google.fetch() returns every page deduped (20 + 20 + 3 = 43 unique)')
      : fail(`google paginated jobs: ${jobs.length}`);
  }

  // A page that re-serves ids already seen in this query stops the walk.
  {
    const { ctx, calls } = recordingCtx(() => linkPage(fullPageIds(500)));
    const jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] }, max_pages: 10 }, ctx);
    calls.length === 2 && jobs.length === PAGE_SIZE
      ? pass('google.fetch() stops when a page repeats ids already seen in the same query')
      : fail(`google re-serve stop: ${calls.length} requests, ${jobs.length} jobs`);
  }

  // ── pagination ends only on proof of the end (providers/_paginate.mjs) ──
  // No page cap: the old default stopped every query at 10 pages (200
  // postings) and clamped max_pages at 50 (1,000). These boards are bigger.
  {
    // 5,010 postings for one query = 250 full pages + one short page of 10.
    const TOTAL = 5010;
    const sized = (c) => {
      const page = Number(pageOf(c.url) || '1');
      const start = (page - 1) * PAGE_SIZE;
      return linkPage(Array.from({ length: Math.max(0, Math.min(PAGE_SIZE, TOTAL - start)) }, (_, i) => String(10_000_000 + start + i)));
    };
    let { ctx, calls } = recordingCtx(sized);
    let jobs;
    let logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] } }, ctx); });
    jobs.length === TOTAL && new Set(jobs.map((j) => j.externalId)).size === TOTAL && calls.length === 251
      && !boardTruncation(jobs) && !logged.some((l) => /partly read|cap/.test(l))
      ? pass('google.fetch() reads a 5,010-posting query whole (251 pages, past the old 10/50-page caps) and ends on the short page')
      : fail(`google big query: ${calls.length} requests, ${jobs?.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, ${JSON.stringify(logged)}`);

    // An exact page multiple (5,000 = 250 full pages) ends on the following empty page.
    const exact = (c) => (Number(pageOf(c.url) || '1') > 250 ? '<!doctype html><p>No more results</p>' : sized(c));
    ({ ctx, calls } = recordingCtx(exact));
    logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] } }, ctx); });
    jobs.length === 5000 && calls.length === 251 && !boardTruncation(jobs)
      ? pass('google.fetch() reads an exact-page-multiple query whole, ending on the empty page')
      : fail(`google exact multiple: ${calls.length} requests, ${jobs?.length} jobs`);

    // max_pages on the entry is an explicit sample: honoured per query, reported (entry-limit).
    ({ ctx, calls } = recordingCtx(sized));
    logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] }, max_pages: 2 }, ctx); });
    calls.length === 2 && jobs.length === PAGE_SIZE * 2 && boardTruncation(jobs)?.reason === 'entry-limit'
      && logged.some((l) => /Google partly read \(entry-limit/.test(l))
      ? pass('google.fetch() entry max_pages is a reported partial read (entry-limit), never silent')
      : fail(`google entry max_pages: ${calls.length} requests, ${jobs?.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, ${JSON.stringify(logged)}`);

    // A health probe (ctx.maxPages: 1) is one request, silent.
    ({ ctx, calls } = recordingCtx(sized));
    logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy', 'ops'] } }, { ...ctx, maxPages: 1 }); });
    calls.length === 1 && jobs.length === PAGE_SIZE && !boardTruncation(jobs) && !logged.some((l) => /partly read/.test(l))
      ? pass('google.fetch() probe (ctx.maxPages: 1) is one request, silent, untagged')
      : fail(`google probe: ${calls.length} requests, ${jobs?.length} jobs, ${JSON.stringify(logged)}`);
  }
  {
    // A short page is the end of the results, not a truncation: nothing warns.
    const { ctx, calls } = recordingCtx((c) => (Number(pageOf(c.url) || '1') === 1 ? linkPage(fullPageIds(3000)) : linkPage(['3100', '3101'])));
    let jobs;
    const logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] }, max_pages: 2 }, ctx); });
    calls.length === 2 && !boardTruncation(jobs) && !logged.some((l) => /partly read/.test(l))
      ? pass('google.fetch() does not report a partial read when the last page allowed is a short one')
      : fail(`google short page at the limit: ${calls.length} requests, ${JSON.stringify(logged)}`);
  }

  // A later query whose first page overlaps an earlier query still walks its own
  // deeper pages (cross-query overlap must not shortcut the walk).
  {
    const q1p1 = fullPageIds(100);
    const query = (url) => {
      const page = Number(pageOf(url) || '1');
      if (qOf(url) === 'alpha') return page === 1 ? linkPage(q1p1) : linkPage(['150', '151']); // full, then short (new ids)
      // 'beta' page 1 re-serves alpha's 20 ids (all overlap byId), page 2 is new.
      return page === 1 ? linkPage(q1p1) : linkPage(['900', '901']);
    };
    const { ctx, calls } = recordingCtx((c) => query(c.url));
    const jobs = await provider.fetch({ name: 'Google', google: { queries: ['alpha', 'beta'] }, max_pages: 10 }, ctx);
    const ids = new Set(jobs.map((j) => j.externalId));
    calls.length === 4 && ids.size === PAGE_SIZE + 2 + 2 && ids.has('900') && ids.has('901')
      ? pass('google.fetch() walks a later query\'s deeper pages even when its first page overlaps an earlier query')
      : fail(`google cross-query overlap: ${calls.length} requests, ${ids.size} unique ids`);
  }

  // The live page's card markup (trimmed from a 2026-09-24 results page). The
  // same results list other Alphabet companies' postings, so the card's
  // employer is the company, the <h3> is the title (a slug loses "/", "&" and
  // casing), and "+N more" is Google collapsing the location list.
  const card = (id, slug, title, employerLine) => `<li class="lLd3Je"><div><h3 class="QJPWVe">${title}</h3>`
    + `<p class="l103df">${employerLine}</p><div class="Xsxa1e"><h4>Minimum qualifications</h4></div>`
    + `<a class="WpHeLc" href="jobs/results/${id}-${slug}?q=business+operations&amp;sort_by=date" aria-label="Learn more about ${title}" jsname="hSRGPd"></a></div></li>`;
  const CARDS_HTML = `<!doctype html><h3 class="mUzaXb">Filters</h3><ul>`
    + card('127792359805985478', 'product-manager-ii-youtube-ads', 'Product Manager II, YouTube Ads &amp; AI/ML',
      'YouTube | <span class="pwO9Dc"><span class="r0wTof ">Kirkland, WA, USA</span><span class="r0wTof p3oCrc">; Mountain View, CA, USA</span><span class="BVHzed">; +2 more</span><span class="Z2gFhf">; +1 more</span></span>')
    + card('95645113710977734', 'associate-business-operations-and-strategy', 'Associate, Business Operations and Strategy',
      'Google | <span class="pwO9Dc"><span class="r0wTof ">San Jose, CA, USA</span></span>')
    + `</ul>`;
  {
    const { ctx } = recordingCtx(() => CARDS_HTML);
    const jobs = await provider.fetch({ ...ENTRY, google: { queries: ['business operations'] } }, ctx);
    const yt = jobs.find((x) => x.externalId === '127792359805985478');
    const g = jobs.find((x) => x.externalId === '95645113710977734');
    yt?.company === 'YouTube' && g?.company === 'Google'
      ? pass('google.fetch() attributes each posting to the employer its card names, not the entry name')
      : fail(`google employer attribution: ${JSON.stringify(jobs.map((x) => [x.externalId, x.company]))}`);
    yt?.title === 'Product Manager II, YouTube Ads & AI/ML' && g?.title === 'Associate, Business Operations and Strategy'
      ? pass('google.fetch() takes the title from the card, entities decoded, not from the slug')
      : fail(`google card titles: ${JSON.stringify(jobs.map((x) => x.title))}`);
    yt?.location === 'Kirkland, WA, USA; Mountain View, CA, USA' && g?.location === 'San Jose, CA, USA'
      ? pass('google.fetch() reads the card locations and drops Google\'s "+N more" overflow')
      : fail(`google card locations: ${JSON.stringify(jobs.map((x) => x.location))}`);
    yt?.url === 'https://www.google.com/about/careers/applications/jobs/results/127792359805985478-product-manager-ii-youtube-ads'
      ? pass('google.fetch() rebuilds the public URL without the query string the card link carries')
      : fail(`google card url: ${yt?.url}`);
  }

  // Entity-escaped markup in a card must not decode into live markup.
  {
    const hostile = card('555000111', 'x', 'Analyst &lt;script&gt;alert(1)&lt;/script&gt; Ops',
      'Google &lt;img src=x onerror=alert(1)&gt; | <span class="r0wTof ">&lt;b&gt;Austin, TX, USA&lt;/b&gt;</span>');
    const { ctx } = recordingCtx(() => `<ul>${hostile}</ul>`);
    const [j] = await provider.fetch({ ...ENTRY, google: { queries: ['x'] } }, ctx);
    j && ![j.title, j.company, j.location].some((v) => /<\/?[a-z]/i.test(v))
      ? pass('google.fetch() never turns entity-escaped markup into live tags')
      : fail(`google decoded markup: ${JSON.stringify(j && [j.title, j.company, j.location])}`);
  }

  for (const queries of [[''], ['   '], ['', 'business strategy'], ['alpha', 'beta']]) {
    const { ctx } = recordingCtx(() => linkPage([]));
    const jobs = await provider.fetch({ name: 'Google', google: { queries } }, ctx);
    const expected = queries.every(q => q.trim()) ? { config: 'google.queries', queries } : undefined;
    JSON.stringify(jobs.queryScope) === JSON.stringify(expected)
      ? pass('Google query scope agrees with ' + JSON.stringify(queries))
      : fail('Unexpected query scope for ' + JSON.stringify(queries));
  }

  // ── probe: ctx.maxPages walks one query, one page, one request ──
  {
    const { ctx, calls } = recordingCtx(() => linkPage(fullPageIds(100))); // a full page
    await provider.fetch(ENTRY, { ...ctx, maxPages: 1 });
    calls.length === 1 && pageOf(calls[0].url) === null
      ? pass('google.fetch() spends exactly one request under ctx.maxPages, even with a full page and two queries')
      : fail(`google probe made ${calls.length} requests: ${calls.map((c) => c.url)}`);
  }

  // A failed unrestricted request leaves a keyword-only, truncated result.
  {
    const { ctx } = recordingCtx(({ url }) => {
      if (!qOf(url)) throw Object.assign(new Error('Not Found'), { status: 404 });
      return linkPage(['5000']);
    });
    let jobs;
    await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['', 'engineer'] } }, ctx); });
    jobs.length === 1 && jobs.truncated?.reason === 'fetch-error' && JSON.stringify(jobs.queryScope?.queries) === '["engineer"]'
      ? pass('google.fetch() reports keyword scope when the unrestricted request fails')
      : fail('google.fetch() lost keyword scope or truncation after the unrestricted request failed');
  }

  // ── error handling ──
  {
    // First request fails -> throws (broken board, not an empty one).
    const boom = Object.assign(new Error('Service Unavailable'), { status: 503 });
    const { ctx } = recordingCtx(() => { throw boom; });
    let threw = null;
    try { await provider.fetch({ name: 'Google', google: { queries: ['strategy'] } }, ctx); } catch (e) { threw = e; }
    threw === boom
      ? pass('google.fetch() throws when the first request fails, rather than reading as empty')
      : fail(`google first-request failure: ${threw?.message}`);
  }
  {
    // A later page fails -> keep the pages already collected and warn, without
    // misfiring the max_pages warning.
    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const query = (url) => { if (Number(pageOf(url) || '1') >= 2) throw err404; return linkPage(fullPageIds(100)); };
    const { ctx } = recordingCtx((c) => query(c.url));
    let jobs; let logged;
    logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { queries: ['strategy'] }, max_pages: 5 }, ctx); });
    jobs?.length === PAGE_SIZE && jobs.truncated?.reason === 'fetch-error' && jobs.truncated?.fetched === PAGE_SIZE && logged.some((l) => /stopped "strategy" at page 2/.test(l)) && !logged.some((l) => /raise max_pages/.test(l))
      ? pass('google.fetch() keeps the pages collected when a later page fails, warns, and marks fetch-error')
      : fail(`google later-page failure: ${jobs?.length} jobs, ${JSON.stringify(logged)}, truncated=${JSON.stringify(jobs?.truncated)}`);
  }
  {
    // A later query whose first request fails keeps the earlier query's jobs,
    // warns, and does not throw.
    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const query = (url) => { if (qOf(url) === 'beta') throw err404; return linkPage(['4000', '4001']); };
    const { ctx } = recordingCtx((c) => query(c.url));
    let jobs; let threw = null;
    const logged = await captureErrors(async () => {
      try { jobs = await provider.fetch({ name: 'Google', google: { queries: ['alpha', 'beta'] } }, ctx); } catch (e) { threw = e; }
    });
    !threw && jobs?.length === 2 && jobs.truncated?.reason === 'fetch-error' && logged.some((l) => /stopped "beta" at page 1/.test(l))
      ? pass('google.fetch() keeps an earlier query\'s jobs when a later query\'s first request fails, warns, and marks fetch-error')
      : fail(`google later-query failure: threw=${threw?.message} jobs=${jobs?.length} ${JSON.stringify(logged)}, truncated=${JSON.stringify(jobs?.truncated)}`);
  }
  {
    // An earlier query whose first request fails keeps a later query's jobs,
    // warns, and does not throw.
    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const query = (url) => { if (qOf(url) === 'alpha') throw err404; return linkPage(['5000', '5001']); };
    const { ctx } = recordingCtx((c) => query(c.url));
    let jobs; let threw = null;
    const logged = await captureErrors(async () => {
      try { jobs = await provider.fetch({ name: 'Google', google: { queries: ['alpha', 'beta'] } }, ctx); } catch (e) { threw = e; }
    });
    !threw && jobs?.length === 2 && jobs.truncated?.reason === 'fetch-error' && logged.some((l) => /stopped "alpha" at page 1/.test(l))
      ? pass('google.fetch() keeps a later query\'s jobs when an earlier query\'s first request fails, warns, and marks fetch-error')
      : fail(`google earlier-query failure: threw=${threw?.message} jobs=${jobs?.length} ${JSON.stringify(logged)}, truncated=${JSON.stringify(jobs?.truncated)}`);
  }
  {
    // When EVERY query fails on page 1, throws the first query's error (total outage).
    const errAlpha = Object.assign(new Error('alpha failed'), { status: 503 });
    const errBeta = Object.assign(new Error('beta failed'), { status: 500 });
    const query = (url) => {
      if (qOf(url) === 'alpha') throw errAlpha;
      throw errBeta;
    };
    const { ctx } = recordingCtx((c) => query(c.url));
    let threw = null;
    try { await provider.fetch({ name: 'Google', google: { queries: ['alpha', 'beta'] } }, ctx); } catch (e) { threw = e; }
    threw === errAlpha
      ? pass('google.fetch() throws the first failure when every query fails on page 1 (total outage)')
      : fail(`google total outage: threw=${threw?.message}, expected alpha failed`);
  }
  {
    // While probing, a rejection propagates unwrapped (verify-portals needs it).
    const boom = Object.assign(new Error('budget'), { status: 503 });
    const { ctx } = recordingCtx(() => { throw boom; });
    let threw = null;
    try { await provider.fetch(ENTRY, { ...ctx, maxPages: 1 }); } catch (e) { threw = e; }
    threw === boom
      ? pass('google.fetch() propagates a fetch rejection unwrapped during a probe')
      : fail(`google probe rejection: ${threw?.message}`);
  }

  // ── full_board: one unqueried walk of the whole listing ──
  {
    const FULL = { name: 'Google', google: { full_board: true, queries: ['strategy', 'ops'], location: 'United States' } };
    // Page 1 is the real card markup (title, employer, locations); pages 2..N
    // are full link pages; the last is short.
    const lastPage = 60;
    const respond = (c) => {
      const page = Number(pageOf(c.url) || '1');
      if (page === 1) return CARDS_HTML.replace('</ul>', linkPage(fullPageIds(900000).slice(0, PAGE_SIZE - 2)) + '</ul>');
      if (page < lastPage) return linkPage(fullPageIds(1000000 + page * PAGE_SIZE));
      return linkPage(['7', '8', '9']);
    };
    const { ctx, calls } = recordingCtx(respond);
    let jobs;
    const logged = await captureErrors(async () => { jobs = await provider.fetch(FULL, ctx); });

    calls.every((c) => qOf(c.url) === null && /[?&]location=United\+States\b/.test(c.url) && /[?&]sort_by=date\b/.test(c.url) && c.opts?.redirect === 'error')
      ? pass('full_board requests the listing with no q, keeps location and sort_by=date, redirect:"error" throughout')
      : fail(`full_board request URLs: ${calls.slice(0, 3).map((c) => c.url).join(' ')}`);
    calls.length === lastPage
      ? pass('full_board walks one listing to its short last page, and ignores queries')
      : fail(`full_board made ${calls.length} requests, expected ${lastPage}`);
    jobs.truncated === undefined && !logged.some((l) => /cap/.test(l))
      ? pass('full_board that reaches the end of the listing is not marked partial')
      : fail(`full_board end: truncated=${JSON.stringify(jobs.truncated)}, logged ${JSON.stringify(logged)}`);
    const yt = jobs.find((x) => x.externalId === '127792359805985478');
    yt?.title === 'Product Manager II, YouTube Ads & AI/ML' && yt?.company === 'YouTube'
      && yt?.location === 'Kirkland, WA, USA; Mountain View, CA, USA'
      ? pass('full_board rows carry the card\'s real title, employer and locations, so title, blacklist and location filters see them')
      : fail(`full_board card row = ${JSON.stringify(yt)}`);
    JSON.stringify(yt?.locations) === JSON.stringify(['Kirkland, WA, USA', 'Mountain View, CA, USA'])
      && !('locations' in (jobs.find((x) => x.externalId === '7') || { locations: 1 }))
      ? pass('google.fetch() returns the card\'s separate locations as locations, omitted when the card names none')
      : fail(`locations = ${JSON.stringify(yt?.locations)}`);
  }
  {
    // full_board has no page budget either; max_pages on the entry is a reported sample.
    const { ctx, calls } = recordingCtx((c) => linkPage(fullPageIds(5000000 + Number(pageOf(c.url) || '1') * PAGE_SIZE)));
    let jobs;
    const logged = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { full_board: true }, max_pages: 3 }, ctx); });
    calls.length === 3 && jobs.truncated?.reason === 'entry-limit' && jobs.truncated?.fetched === PAGE_SIZE * 3
      && logged.some((l) => /Google partly read \(entry-limit, 60 read\)/.test(l))
      ? pass('full_board with an entry max_pages is a reported partial read (entry-limit)')
      : fail(`full_board entry limit: ${calls.length} calls, truncated=${JSON.stringify(jobs?.truncated)}, logged ${JSON.stringify(logged)}`);
  }
  {
    const { ctx, calls } = recordingCtx((c) => linkPage(fullPageIds(6000000 + Number(pageOf(c.url) || '1') * PAGE_SIZE)));
    await provider.fetch({ name: 'Google', google: { full_board: true } }, { ...ctx, maxPages: 1 });
    calls.length === 1 && qOf(calls[0].url) === null
      ? pass('full_board under ctx.maxPages makes one request')
      : fail(`full_board probe: ${calls.length} calls`);
    const boom = new Error('down');
    let thrown = null;
    try {
      await provider.fetch({ name: 'Google', google: { full_board: true } }, { ...recordingCtx(() => { throw boom; }).ctx, maxPages: 1 });
    } catch (e) { thrown = e; }
    thrown === boom
      ? pass('full_board propagates a rejection unwrapped during a probe')
      : fail(`full_board probe rejection: ${thrown}`);
  }

  // ── page 1 links to postings but no card parses -> throw, not an empty board ──
  {
    // A posting ID that is not numeric: counted as a posting link, never parsed.
    const odd = (id) => `<a href="jobs/results/${id}-role">x</a>`;
    const page1 = `<!doctype html>${['aaa', 'bbb', 'ccc'].map(odd).join('\n')}`;
    let thrown = null;
    try {
      await provider.fetch({ name: 'Google', google: { full_board: true } }, recordingCtx(() => page1).ctx);
    } catch (e) { thrown = e; }
    thrown && /no card could be parsed/.test(thrown.message)
      ? pass('page 1 with posting links but no parsed cards throws')
      : fail(`unparsable page 1 should throw, got ${thrown}`);
    const empty = await provider.fetch({ name: 'Google', google: { full_board: true } },
      recordingCtx(() => '<!doctype html><a href="jobs/results/?location=US">all</a>').ctx);
    Array.isArray(empty) && empty.length === 0
      ? pass('page 1 with no posting links still returns []')
      : fail(`empty page 1 should return [], got ${JSON.stringify(empty)}`);
    const { ctx, calls } = recordingCtx(({ n }) => (n === 0 ? linkPage(fullPageIds(1000)) : page1));
    let later;
    const warned = await captureErrors(async () => { later = await provider.fetch({ name: 'Google', google: { full_board: true } }, ctx); });
    later.length === PAGE_SIZE && calls.length === 2
      && later.truncated?.reason === 'unparsable-page' && later.truncated?.fetched === PAGE_SIZE
      && warned.some((l) => /stopped the full board at page 2/.test(l))
      ? pass('an unparsable later page ends the walk, warns, and marks the result partial')
      : fail(`later unparsable page: ${later.length} jobs, ${calls.length} calls, truncated=${JSON.stringify(later.truncated)}`);
    const { ctx: endCtx } = recordingCtx(({ n }) => (n === 0 ? linkPage(fullPageIds(1000)) : '<!doctype html><p>No more results</p>'));
    const ended = await provider.fetch({ name: 'Google', google: { full_board: true } }, endCtx);
    ended.length === PAGE_SIZE && ended.truncated === undefined
      ? pass('a later page with no posting links is the normal end (no marker)')
      : fail(`later empty page: truncated=${JSON.stringify(ended.truncated)}`);
  }

  // ── short-page stop counts posting links, not parsed cards ──
  {
    const { countPostingLinks, postingLinkIds } = mod;
    // 19 cards + 1 posting whose ID the parser cannot read = a full page of 20.
    const mixed = (start) => `<!doctype html>${fullPageIds(start).slice(0, PAGE_SIZE - 1).map((id) => link(id)).join('\n')}
<a href="jobs/results/x${start}-odd">x</a>`;
    const { ctx, calls } = recordingCtx(({ n }) => (n === 0 ? mixed(2000) : linkPage(['3000', '3001'])));
    let jobs;
    const unreadWarn = await captureErrors(async () => { jobs = await provider.fetch({ name: 'Google', google: { full_board: true } }, ctx); });
    calls.length === 2 && jobs.length === PAGE_SIZE - 1 + 2
      ? pass('a full page with one unparsable posting link is not read as short')
      : fail(`mixed full page: ${calls.length} calls, ${jobs.length} jobs`);
    jobs.truncated?.reason === 'unread-postings' && jobs.truncated?.fetched === PAGE_SIZE + 1
      && unreadWarn.some((l) => /could not read 1 linked posting\(s\) \(21 read\)/.test(l))
      ? pass('a linked posting no card returned marks the result partial and warns')
      : fail(`unread posting: truncated=${JSON.stringify(jobs.truncated)}`);
    // Page 1 links a posting with no title anywhere; page 2 returns its card.
    // Every posting is in the result, so it is not marked partial.
    const titleless = `<!doctype html>${fullPageIds(5000).slice(0, PAGE_SIZE - 1).map((id) => link(id)).join('\n')}
<a href="jobs/results/5999">x</a>`;
    const { ctx: lateCtx, calls: lateCalls } = recordingCtx(({ n }) => (n === 0 ? titleless : linkPage(['5999', '6000'])));
    let late;
    const lateWarn = await captureErrors(async () => { late = await provider.fetch({ name: 'Google', google: { full_board: true } }, lateCtx); });
    lateCalls.length === 2 && late.length === PAGE_SIZE + 1 && late.truncated === undefined
      && !lateWarn.some((l) => /could not read/.test(l))
      ? pass('a posting a later page returns is not left marked unread')
      : fail(`late return: ${lateCalls.length} calls, ${late.length} jobs, truncated=${JSON.stringify(late.truncated)}`);
    // Single quotes, no slug, mixed case: the parser reads every link shape the counter counts.
    const shapes = `<!doctype html><h3>Single</h3><a href='jobs/results/71-single'>x</a>
<h3>Bare</h3><A HREF=jobs/results/72>x</A>`;
    const shaped = mod.parseResultsPage(shapes);
    shaped.map((c) => `${c.id}:${c.title}`).join(',') === '71:Single,72:Bare'
      && countPostingLinks(shapes) === shaped.length
      ? pass('parseResultsPage reads every link shape countPostingLinks counts')
      : fail(`link shapes: ${JSON.stringify(shaped)}`);
    const { ctx: bareCtx } = recordingCtx(() => `<!doctype html><h3>Bare</h3><a href="jobs/results/72">x</a>`);
    const bare = await provider.fetch({ name: 'Google', google: { full_board: true } }, bareCtx);
    bare[0]?.url.endsWith('/jobs/results/72') && bare.truncated === undefined
      ? pass('a posting link with no slug keeps a working URL')
      : fail(`bare link url: ${bare[0]?.url}`);
    // Page 2 repeats 19 postings from page 1 and adds one new posting whose
    // card does not parse: that is new content, so the walk goes on to page 3.
    const repeatPlusOdd = `<!doctype html>${fullPageIds(2000).slice(0, PAGE_SIZE - 1).map((id) => link(id)).join('\n')}
<a href='jobs/results/2500-odd'>x</a>`;
    const { ctx: rpCtx, calls: rpCalls } = recordingCtx(({ n }) => (n === 0 ? linkPage(fullPageIds(2000))
      : n === 1 ? repeatPlusOdd : linkPage(['4000', '4001'])));
    const rp = await provider.fetch({ name: 'Google', google: { full_board: true } }, rpCtx);
    rpCalls.length === 3 && rp.length === PAGE_SIZE + 1 + 2 && rp.truncated === undefined
      && rp.some((j) => j.externalId === '2500')
      ? pass('a repeated page with one new single-quoted posting returns it and walks on')
      : fail(`repeat + odd: ${rpCalls.length} calls, ${rp.length} jobs, truncated=${JSON.stringify(rp.truncated)}`);
    // A page that only repeats earlier postings still ends the walk.
    const { ctx: reCtx, calls: reCalls } = recordingCtx(() => linkPage(fullPageIds(2000)));
    await provider.fetch({ name: 'Google', google: { full_board: true } }, reCtx);
    reCalls.length === 2
      ? pass('a page that only repeats earlier postings still ends the walk')
      : fail(`re-served page: ${reCalls.length} calls`);
    [...postingLinkIds(`${link('77')}<a href='jobs/results/77-other'>y</a><a href="jobs/results/abc">z</a>`)].join(',') === '77,abc'
      ? pass('postingLinkIds keys a posting by its numeric ID')
      : fail('postingLinkIds keyed wrongly');
    countPostingLinks(mixed(2000)) === PAGE_SIZE
      && countPostingLinks('<a href="jobs/results/?q=x">a</a><a href="https://www.google.com/about/careers/applications/jobs/results/">b</a>') === 0
      && countPostingLinks(`${link('5')}${link('5')}`) === 1
      ? pass('countPostingLinks counts distinct postings and skips listing links')
      : fail('countPostingLinks miscounted');
  }

  // ── posted date: read from the page's inline AF_initDataCallback data block ──
  // Shape observed live 2026-11-23: data = [jobs[], null, total, pageSize], each
  // job [0] id, [1] title, …, [12] [postedEpochSeconds, nanos].
  const dataRow = (id, epochS) => {
    const row = Array(13).fill(null);
    row[0] = id; row[1] = `Role ${id}`;
    row[12] = epochS === undefined ? null : [epochS, 116000000];
    return row;
  };
  const dataBlock = (rows, key = 'ds:1') =>
    `<script>AF_initDataCallback({key: '${key}', hash: '2', data:${JSON.stringify([rows, null, rows.length, 20])}, sideChannel: {}});</script>`;
  const NOV_20 = 1795190400; // 2026-11-20T00:00:00Z
  {
    // A row's date attaches to the card with the same id, as epoch ms; a card
    // whose row has no date gets no postedAt (unknown, not stale).
    const html = `${dataBlock([dataRow('111', NOV_20), dataRow('222')])}${linkPage(['111', '222'])}`;
    const { ctx } = recordingCtx(() => html);
    const jobs = await provider.fetch({ name: 'Google', google: { queries: ['x'] } }, ctx);
    const a = jobs.find((j) => j.externalId === '111');
    const b = jobs.find((j) => j.externalId === '222');
    a?.postedAt === NOV_20 * 1000 && b && !('postedAt' in b)
      ? pass('google.fetch() sets postedAt (epoch ms) from the data block, and omits it for a row with no date')
      : fail(`google postedAt: ${JSON.stringify(jobs)}`);
  }
  {
    // No data block, or a block that does not parse: cards still come back, undated.
    const broken = `<script>AF_initDataCallback({key: 'ds:1', hash: '2', data:[[["111", sideChannel: {}});</script>`;
    for (const [label, html] of [['no block', linkPage(['111'])], ['malformed block', `${broken}${linkPage(['111'])}`]]) {
      const { ctx } = recordingCtx(() => html);
      const jobs = await provider.fetch({ name: 'Google', google: { queries: ['x'] } }, ctx);
      jobs.length === 1 && !('postedAt' in jobs[0])
        ? pass(`google.fetch() keeps the card without postedAt when the page has ${label}`)
        : fail(`google ${label}: ${JSON.stringify(jobs)}`);
    }
  }
  {
    // The block is found by shape, not by key, and an implausible epoch is dropped.
    const { parsePostedDates } = mod;
    const other = `<script>AF_initDataCallback({key: 'ds:0', hash: '1', data:["config", 1], sideChannel: {}});</script>`;
    const dates = typeof parsePostedDates === 'function'
      ? parsePostedDates(`${other}${dataBlock([dataRow('111', NOV_20), dataRow('222', 5), dataRow('abc', NOV_20)], 'ds:7')}`)
      : new Map();
    dates.get('111') === NOV_20 * 1000 && !dates.has('222') && !dates.has('abc') && dates.size === 1
      ? pass('parsePostedDates() finds the block by shape under any key and drops pre-2000 epochs and non-numeric ids')
      : fail(`parsePostedDates: ${JSON.stringify([...dates])}`);
  }
  {
    // Descriptions ride in the block, so ", sideChannel:" inside a JSON string
    // must not cut the block short and cost every date on the page.
    const { parsePostedDates } = mod;
    const tricky = dataRow('111', NOV_20);
    tricky[3] = 'Own the build, sideChannel: attacks and all';
    const dates = typeof parsePostedDates === 'function'
      ? parsePostedDates(dataBlock([tricky, dataRow('222', NOV_20)]))
      : new Map();
    dates.size === 2
      ? pass('parsePostedDates() reads past ", sideChannel:" inside a description string')
      : fail(`parsePostedDates early cut: ${JSON.stringify([...dates])}`);
  }
  {
    // Future epochs (milliseconds read as seconds, say) are dropped; a digit-string
    // epoch is read; a later block is used when the first shaped one has no dates.
    const { parsePostedDates } = mod;
    const NOW = (NOV_20 + 3 * 86_400) * 1000;
    const rows = [dataRow('111', NOV_20 * 1000), dataRow('222', NOV_20 + 30 * 86_400), dataRow('333')];
    rows[2][12] = [String(NOV_20), 0];
    const undated = dataBlock([dataRow('999')], 'ds:0');
    const dates = typeof parsePostedDates === 'function'
      ? parsePostedDates(`${undated}${dataBlock(rows)}`, NOW)
      : new Map();
    dates.size === 1 && dates.get('333') === NOV_20 * 1000
      ? pass('parsePostedDates() drops future and ms-scale epochs, reads a digit-string epoch, and moves past an undated block')
      : fail(`parsePostedDates bounds: ${JSON.stringify([...dates])}`);
  }
  {
    // Cards with no dates anywhere: one warning, because max_posting_age_days has
    // silently stopped applying. Dated cards: no warning.
    const run = async (html) => {
      const { ctx } = recordingCtx(() => html);
      return captureErrors(() => provider.fetch({ name: 'Google', google: { queries: ['x', 'y'] } }, ctx));
    };
    const undatedLog = await run(linkPage(['111']));
    const datedLog = await run(`${dataBlock([dataRow('111', NOV_20)])}${linkPage(['111'])}`);
    undatedLog.filter((l) => /no posting dates/.test(l)).length === 1 && !datedLog.some((l) => /no posting dates/.test(l))
      ? pass('google.fetch() warns once when a board returns jobs but no posting dates, and not when it has dates')
      : fail(`google no-dates warning: undated=${JSON.stringify(undatedLog)} dated=${JSON.stringify(datedLog)}`);
  }
  {
    // A page whose dates belong to none of its cards still warns: the check is on
    // the returned jobs, not on whether some date was parsed.
    const { ctx } = recordingCtx(() => `${dataBlock([dataRow('222', NOV_20)])}${linkPage(['111'])}`);
    const log = await captureErrors(() => provider.fetch({ name: 'Google', google: { queries: ['x'] } }, ctx));
    log.filter((l) => /no posting dates/.test(l)).length === 1
      ? pass('google.fetch() warns when dates were parsed but none matched a returned job')
      : fail(`google unmatched-dates warning: ${JSON.stringify(log)}`);
  }
  {
    // The text "AF_initDataCallback(" inside a description does not end the block.
    const { parsePostedDates } = mod;
    const tricky = dataRow('111', NOV_20);
    tricky[3] = 'See AF_initDataCallback({key: \'ds:9\', hash: \'1\', data: in our docs';
    const dates = typeof parsePostedDates === 'function'
      ? parsePostedDates(dataBlock([tricky, dataRow('222', NOV_20)]))
      : new Map();
    dates.size === 2
      ? pass('parsePostedDates() reads past "AF_initDataCallback(" inside a description string')
      : fail(`parsePostedDates quoted callback: ${JSON.stringify([...dates])}`);
  }
  {
    // A job kept from an earlier query without a date takes the date a later
    // query's page has for it; one job per id either way.
    const { ctx } = recordingCtx((c) => (qOf(c.url) === 'alpha'
      ? linkPage(['111'])
      : `${dataBlock([dataRow('111', NOV_20)])}${linkPage(['111'])}`));
    const jobs = await provider.fetch({ name: 'Google', google: { queries: ['alpha', 'beta'] } }, ctx);
    jobs.length === 1 && jobs[0].postedAt === NOV_20 * 1000
      ? pass('google.fetch() fills a missing postedAt from a later query that repeats the job')
      : fail(`google later-date fill: ${JSON.stringify(jobs)}`);
  }
  {
    // full_board reads the same results pages, so its rows carry the date too.
    const { ctx } = recordingCtx(() => `${dataBlock([dataRow('111', NOV_20)])}${linkPage(['111', '222'])}`);
    const jobs = await provider.fetch({ name: 'Google', google: { full_board: true } }, ctx);
    const dated = jobs.find((j) => j.externalId === '111');
    const undated = jobs.find((j) => j.externalId === '222');
    jobs.length === 2 && dated?.postedAt === NOV_20 * 1000 && undated && !('postedAt' in undated)
      ? pass('full_board attaches postedAt from the data block and leaves an unmatched card undated')
      : fail(`google full_board postedAt: ${JSON.stringify(jobs)}`);
  }

  // ── feed mode (#8160): one GET of the public jobs/feed.xml ──
  {
    const { parseFeed, feedMatchesLocation } = mod;
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const feedJob = ({ id, title, employer = 'Google', published = '2026-11-20T08:00:00.000Z', html = '<p>Role</p>', places = [['Austin', 'TX', 'USA']] }) =>
      `<job><published>${published}</published><jobid>${id}</jobid><title>${title}</title><description>${esc(html)}</description>`
      + `<url>https://careers.google.com/jobs/results/${id}-x/</url><employer>${employer}</employer>`
      + `<locations>${places.map(([c, s, k]) => `<location><city>${c}</city>${s ? `<state>${s}</state>` : '<state/>'}<country>${k}</country></location>`).join('')}</locations></job>`;
    const wrap = (jobs) => `<?xml version="1.0" encoding="UTF-8"?><jobs><updated>2026-11-30T00:00:00Z</updated>${jobs.join('')}</jobs>`;
    // The fetch path enforces the 1000-posting floor, so pad with filler postings.
    const filler = Array.from({ length: 1000 }, (_, i) => feedJob({ id: String(1000 + i), title: `Filler ${i}`, places: [['Tokyo', '', 'Japan']] }));
    const FEED_ENTRY = { name: 'Google', google: { feed: true, location: 'United States' } };
    const feedXml = wrap([
      feedJob({ id: '111', title: 'Staff Engineer, T&amp;amp;I Systems, YouTube', employer: 'YouTube', html: '<h3>Minimum qualifications:</h3><ul><li>8 years of experience.</li></ul>&nbsp;Salary &lt; 200k', places: [['Austin', 'TX', 'USA'], ['London', '', 'UK']] }),
      feedJob({ id: '222', title: 'Researcher', employer: 'DeepMind', places: [['London', '', 'UK']] }),
      feedJob({ id: '333', title: 'Analyst', published: 'not-a-date', html: '', places: [['Remote', '', 'USA']] }),
      '<job><jobid>abc</jobid><title>Bad id</title></job>',
      '<job><jobid>444</jobid><title></title></job>',
      ...filler,
    ]);
    const { ctx, calls } = recordingCtx(() => feedXml);
    const jobs = await provider.fetch(FEED_ENTRY, ctx);

    calls.length === 1 && calls[0].url === 'https://www.google.com/about/careers/applications/jobs/feed.xml' && calls[0].opts?.redirect === 'error'
      ? pass('feed mode makes one GET of feed.xml with redirect:"error"')
      : fail(`feed requests: ${JSON.stringify(calls.map((c) => [c.url, c.opts]))}`);
    calls[0]?.opts?.maxBytes > 10 * 1024 * 1024
      ? pass('feed mode raises maxBytes above the 10 MB default (the feed is ~17 MB)')
      : fail(`feed maxBytes: ${calls[0]?.opts?.maxBytes}`);
    jobs.map((j) => j.externalId).join(',') === '111,333'
      ? pass('feed mode filters by location client-side (United States = the feed\'s "USA") and skips malformed rows')
      : fail(`feed ids: ${jobs.map((j) => j.externalId)}`);
    const a = jobs[0];
    a?.url === 'https://www.google.com/about/careers/applications/jobs/results/111' && a.company === 'YouTube'
      ? pass('feed rows use the canonical id-only URL and the employer as company')
      : fail(`feed row: ${JSON.stringify(a)}`);
    a?.title === 'Staff Engineer, T&I Systems, YouTube'
      ? pass('feed titles are decoded through the double escaping')
      : fail(`feed title: ${a?.title}`);
    a?.postedAt === Date.parse('2026-11-20T08:00:00.000Z')
      && a.location === 'Austin, TX, USA; London, UK'
      && JSON.stringify(a.locations) === JSON.stringify(['Austin, TX, USA', 'London, UK'])
      ? pass('feed rows carry postedAt and the structured locations')
      : fail(`feed date/locations: ${JSON.stringify(a)}`);
    /8 years of experience/.test(a?.description ?? '') && !/<[a-z]/i.test(a?.description ?? '') && /Salary < 200k/.test(a?.description ?? '')
      ? pass('feed rows carry the description as plain text (tags stripped, entities decoded)')
      : fail(`feed description: ${JSON.stringify(a?.description)}`);
    const noDate = jobs.find((j) => j.externalId === '333');
    noDate && !('postedAt' in noDate) && !('description' in noDate)
      ? pass('feed row with an unparsable date or empty description omits those keys')
      : fail(`feed sparse row: ${JSON.stringify(noDate)}`);
    jobs.length === 2 && !jobs.some((j) => j.company === 'Google DeepMind')
      ? pass('feed mode leaves out postings outside the location')
      : fail('feed location leak');

    // location: other places; an unset location is the provider's "United States" default.
    const uk = await provider.fetch({ name: 'Google', google: { feed: true, location: 'United Kingdom' } }, recordingCtx(() => feedXml).ctx);
    uk.map((j) => j.externalId).join(',') === '111,222'
      ? pass('feed location aliases United Kingdom to the feed\'s "UK"')
      : fail(`feed uk: ${uk.map((j) => j.externalId)}`);
    uk.find((j) => j.externalId === '222')?.company === 'Google DeepMind'
      ? pass('feed names the DeepMind employer "Google DeepMind"')
      : fail('feed DeepMind company');
    const dflt = await provider.fetch({ name: 'Google', google: { feed: true } }, recordingCtx(() => feedXml).ctx);
    dflt.map((j) => j.externalId).join(',') === '111,333'
      ? pass('feed with no location uses the provider default, United States')
      : fail(`feed default location: ${dflt.map((j) => j.externalId)}`);
    feedMatchesLocation([{ city: 'Austin', state: 'TX', country: 'USA' }], 'Austin')
      && feedMatchesLocation([{ city: 'Austin', state: 'TX', country: 'USA' }], 'tx')
      && feedMatchesLocation([{ city: 'Austin', state: 'TX', country: 'USA' }], 'Austin, TX, USA')
      && !feedMatchesLocation([{ city: 'Austin', state: 'TX', country: 'USA' }], 'Canada')
      && !feedMatchesLocation([], 'United States')
      ? pass('feedMatchesLocation matches country, state, city and the full line')
      : fail('feedMatchesLocation wrong');

    // feed wins over full_board and queries.
    const both = recordingCtx(() => feedXml);
    await provider.fetch({ name: 'Google', google: { feed: true, full_board: true, queries: ['x'] } }, both.ctx);
    both.calls.length === 1 && both.calls[0].url.endsWith('/feed.xml')
      ? pass('feed: true takes precedence over full_board and queries')
      : fail(`feed precedence: ${both.calls.map((c) => c.url)}`);

    // Fail loudly, never a silent empty board.
    const guard = async (xml, re, label) => {
      let thrown = null;
      try { await provider.fetch(FEED_ENTRY, recordingCtx(() => xml).ctx); } catch (e) { thrown = e; }
      thrown && re.test(thrown.message) ? pass(label) : fail(`${label}: got ${thrown?.message}`);
    };
    await guard('<!doctype html><html><body>consent</body></html>', /no <jobs> root/, 'feed that is not the jobs feed throws');
    await guard(feedXml.replace(/<\/jobs>\s*$/, ''), /truncated/, 'feed with no closing </jobs> throws');
    await guard(wrap(filler.slice(0, 5)), /parsed 5 jobs.*expected at least 1000/, 'feed below the sanity floor throws');
    await guard('<jobs></jobs>', /parsed 0 jobs/, 'an empty <jobs> feed throws, not []');
    parseFeed(wrap([feedJob({ id: '1', title: 'One' })]), { minJobs: 1 }).length === 1
      ? pass('parseFeed honours a lower minJobs for unit use')
      : fail('parseFeed minJobs');

    // Malformed nesting must not pair one posting's id with another's title.
    const nested = wrap([feedJob({ id: '5', title: 'Five' })]).replace('</jobs>',
      '<job><jobid>999</jobid><job><jobid>111</jobid><title>Engineer</title></job></jobs>');
    let nestErr = null;
    try { parseFeed(nested, { minJobs: 1 }); } catch (e) { nestErr = e; }
    nestErr && /malformed feed/.test(nestErr.message)
      ? pass('feed with a missing </job> throws instead of mixing two postings')
      : fail(`feed nesting: ${nestErr?.message}`);
    let extraClose = null;
    try { parseFeed(wrap([feedJob({ id: '5', title: 'Five' }), '</job>']), { minJobs: 1 }); } catch (e) { extraClose = e; }
    extraClose && /malformed feed/.test(extraClose.message)
      ? pass('feed with a stray </job> throws')
      : fail(`feed stray close: ${extraClose?.message}`);
    // The same break inside an otherwise full-size feed passes the 1000-posting floor, so only the nesting check can catch it.
    await guard(feedXml.replace('</jobs>', '<job><jobid>999</jobid><job><jobid>111</jobid><title>Engineer</title></job></jobs>'),
      /malformed feed/, 'a missing </job> in a full-size feed is caught by the nesting check, not the floor');

    // Rows carry the posting identity, the id kept as a string (ids exceed 2^53).
    const bigId = '133119160782594758';
    const idJobs = await provider.fetch(FEED_ENTRY, recordingCtx(() => wrap([feedJob({ id: bigId, title: 'Big' }), ...filler])).ctx);
    JSON.stringify(idJobs[0]?.listingIdentity) === JSON.stringify({ ats_provider: 'google', board_slug: 'google', posting_id: bigId })
      && idJobs[0].externalId === bigId
      ? pass('feed rows carry listingIdentity with the string posting id, and keep externalId')
      : fail(`feed listingIdentity: ${JSON.stringify(idJobs[0])}`);

    // A padded jobid keeps the row (URL dedup) but never gets a posting identity.
    const padded = await provider.fetch(FEED_ENTRY, recordingCtx(() => wrap([
      feedJob({ id: `  ${bigId}  `, title: 'Padded' }), feedJob({ id: '777', title: 'Clean' }), ...filler])).ctx);
    const pRow = padded.find((j) => j.title === 'Padded');
    const cRow = padded.find((j) => j.title === 'Clean');
    pRow && pRow.url.endsWith(`/results/${bigId}`) && !('listingIdentity' in pRow)
      && cRow?.listingIdentity?.posting_id === '777'
      ? pass('a padded jobid keeps its row and URL but gets no listingIdentity; a clean id still does')
      : fail(`padded identity: ${JSON.stringify([pRow, cRow])}`);

    // Probe and failure: one request, rejection propagates unwrapped.
    const probe = recordingCtx(() => feedXml);
    await provider.fetch(FEED_ENTRY, { ...probe.ctx, maxPages: 1 });
    probe.calls.length === 1 ? pass('feed under ctx.maxPages makes one request') : fail(`feed probe: ${probe.calls.length}`);
    const boom = Object.assign(new Error('Service Unavailable'), { status: 503 });
    let thrown = null;
    try { await provider.fetch(FEED_ENTRY, { ...recordingCtx(() => { throw boom; }).ctx, maxPages: 1 }); } catch (e) { thrown = e; }
    thrown === boom ? pass('feed propagates a fetch rejection unwrapped') : fail(`feed rejection: ${thrown?.message}`);
  }

} catch (e) {
  fail(`google provider tests crashed: ${e.message}`);
}
