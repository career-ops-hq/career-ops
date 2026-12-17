// tests/providers/deutschebahn.test.mjs — db.jobs search-fragment parser.
import { pass, fail, ROOT } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — deutschebahn (db.jobs search-fragment parser)');
try {
  const dbModule = await import(pathToFileURL(join(ROOT, 'providers/deutschebahn.mjs')).href);
  const db = dbModule.default;
  const { resolveConfig: dbConfig, parseHits: dbParseHits } = dbModule;

  if (db.id === 'deutschebahn') pass('deutschebahn.id is "deutschebahn"');
  else fail(`deutschebahn.id is ${JSON.stringify(db.id)}`);

  // resolveConfig — pins the search id from the URL, defaults when absent.
  const dbCfg = dbConfig({ api: 'https://db.jobs/service/search/de-de/5441588' });
  if (dbCfg && dbCfg.searchBase === 'https://db.jobs/service/search/de-de/5441588') pass('deutschebahn.resolveConfig() pins the search id from the URL');
  else fail(`deutschebahn.resolveConfig() wrong: ${JSON.stringify(dbCfg)}`);
  if (db.detect({ careers_url: 'https://evil.com/x.db.jobs' }) === null && db.detect({ careers_url: 'https://db.jobs.evil.com/x' }) === null) {
    pass('deutschebahn.detect() rejects spoofed hosts');
  } else {
    fail('deutschebahn.detect() should reject spoofed hosts');
  }

  // parseHits — the real markup shape: an <a class="m-search-hit" data-job-id>
  // wrapping the title span and an Arbeitsort <li>.
  const dbHit = (id, title, loc) =>
    `<div class="o-searchpage__item o-searchpage__item--careers"><a href="/de-de/Suche/${title.replace(/[^A-Za-z]+/g, '-')}-1396${id}?jobId=${id}" aria-label="Zum Stellenangebot" class="m-search-hit" data-job-id="${id}" data-unpub-external-date="31.12.2026"><header class="m-search-hit__header"><h3 class="m-search-hit__title"><span class="m-search-hit__title-text" > ${title} </span><span class="m-search-hit__badge">neu</span></h3></header><ul class="m-search-hit__items"><li class="m-search-hit__item"><i class="g-ficon" aria-label="Arbeitsort"></i> ${loc} </li><li class="m-search-hit__item"><i aria-label="Arbeitgeber:in"></i> DB InfraGO AG </li></ul></a></div>`;
  const dbHtml = '<html>' + dbHit('630365', 'Teilprojektleiter:in Tunnel / Logistik', 'München, Deutschland') + dbHit('631112', 'Bauleiter:in Vegetation', 'Koblenz, Deutschland') + '</html>';
  const dbRows = dbParseHits(dbHtml, 'https://db.jobs');
  if (dbRows.length === 2) pass('deutschebahn.parseHits() yields one row per m-search-hit anchor');
  else fail(`deutschebahn.parseHits() returned ${dbRows.length}, expected 2`);
  if (dbRows[0]?.title === 'Teilprojektleiter:in Tunnel / Logistik' && dbRows[0]?.location === 'München, Deutschland') pass('deutschebahn.parseHits() extracts the title span and the Arbeitsort location');
  else fail(`deutschebahn.parseHits() fields wrong: ${JSON.stringify(dbRows[0])}`);
  if (dbRows[0]?.url === 'https://db.jobs/de-de/Suche/Teilprojektleiter-in-Tunnel-Logistik-1396630365?jobId=630365') pass('deutschebahn.parseHits() builds the absolute posting URL');
  else fail(`deutschebahn.parseHits() url wrong: ${JSON.stringify(dbRows[0]?.url)}`);
  if (dbParseHits('<html>no hits</html>', 'https://db.jobs').length === 0 && dbParseHits(undefined, 'https://db.jobs').length === 0) pass('deutschebahn.parseHits() returns [] for hit-less / non-string input');
  else fail('deutschebahn.parseHits() should return [] without hits');

  // decodeEntities (exercised via parseHits) — a malformed/out-of-range
  // numeric entity (a lone surrogate half) must degrade to the literal text,
  // never throw RangeError and abort the whole parse.
  const badHtml = '<html>' + dbHit('700001', 'Bad&#xD800;Entity', 'Berlin, Deutschland') + '</html>';
  const badRows = dbParseHits(badHtml, 'https://db.jobs');
  if (badRows.length === 1 && badRows[0].title === 'Bad&#xD800;Entity') pass('deutschebahn.parseHits() tolerates an invalid numeric entity (no RangeError crash)');
  else fail(`deutschebahn.parseHits() should degrade a malformed entity to literal text, got: ${JSON.stringify(badRows)}`);

  // A full page as the source returns it: PAGE_SIZE hit anchors. Cycling a
  // few ids keeps the fixture's unique postings small while the page still
  // reads as full, the shape tie-order drift produces on the live board.
  const PAGE_SIZE = 1000;
  const fullPage = (ids) => '<html>' + Array.from({ length: PAGE_SIZE }, (_, i) => dbHit(ids[i % ids.length], `Job ${ids[i % ids.length]}`, 'Berlin, Deutschland')).join('') + '</html>';
  if (dbModule.countHitAnchors(fullPage(['1', '2'])) === PAGE_SIZE && dbModule.countHitAnchors(dbHtml) === 2 && dbModule.countHitAnchors(undefined) === 0) pass('deutschebahn.countHitAnchors() counts raw hit anchors, repeats included');
  else fail(`deutschebahn.countHitAnchors() wrong: ${dbModule.countHitAnchors(fullPage(['1', '2']))}`);

  // fetch — paginates ?pageNum=N over full pages, stops on the first empty
  // page past the reported total.
  const dbPages = [fullPage(['630365', '631112']), fullPage(['700000']), '<html><span class="result-count" data-count="3">3 Stellen</span></html>'];
  let dbCalls = 0;
  const dbSeen = [];
  const dbOpts = [];
  const dbCtx = { sleep: async () => {}, fetchText: async (url, opts) => { dbSeen.push(url); dbOpts.push(opts); return dbPages[dbCalls++] ?? '<html></html>'; } };
  const dbJobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, dbCtx);
  if (dbJobs.length === 3 && dbCalls === 3 && !boardTruncation(dbJobs)) pass('deutschebahn.fetch() paginates and stops on the first empty page');
  else fail(`deutschebahn.fetch() returned ${dbJobs.length} jobs after ${dbCalls} calls`);
  if (dbSeen[0]?.includes('pageNum=0') && dbSeen[1]?.includes('pageNum=1')) pass('deutschebahn.fetch() pages via pageNum=N (0-based)');
  else fail(`deutschebahn.fetch() paged wrong: ${JSON.stringify(dbSeen.map((u) => u.match(/pageNum=\d+/)?.[0]))}`);
  if (dbSeen.every((u) => u.includes(`itemsPerPage=${PAGE_SIZE}`))) pass('deutschebahn.fetch() requests 1000 hits per page');
  else fail(`deutschebahn.fetch() page size wrong: ${JSON.stringify(dbSeen.map((u) => u.match(/itemsPerPage=\d+/)?.[0]))}`);
  if (dbOpts.every((o) => o?.redirect === 'error')) pass('deutschebahn.fetch() passes redirect:\'error\' on every request');
  else fail(`deutschebahn.fetch() redirect option wrong: ${JSON.stringify(dbOpts.map((o) => o?.redirect))}`);
  if (dbOpts.every((o) => o?.timeoutMs >= 30_000)) pass('deutschebahn.fetch() raises the per-request timeout for the multi-megabyte page');
  else fail(`deutschebahn.fetch() timeout wrong: ${JSON.stringify(dbOpts.map((o) => o?.timeoutMs))}`);

  // The stop reads the source's own page size: a short page ends the walk. A
  // full page that repeats only hits already read is the server looping
  // (pageNum ignored), the walk's proof of the end (providers/_paginate.mjs);
  // tie-order drift overlaps pages at their edges, never a whole 1000-hit page.
  let shortCalls = 0;
  const shortJobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, { sleep: async () => {}, fetchText: async () => { shortCalls++; return dbHtml; } });
  if (shortJobs.length === 2 && shortCalls === 1) pass('deutschebahn.fetch() stops after a short page');
  else fail(`deutschebahn.fetch() short-page stop wrong: ${shortJobs.length} jobs after ${shortCalls} calls`);
  const repeatPages = [fullPage(['500001', '500003']), fullPage(['500001', '500002']), fullPage(['500002']), fullPage(['500004']), '<html></html>'];
  let repeatCalls = 0;
  const repeatJobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, { sleep: async () => {}, fetchText: async () => repeatPages[repeatCalls++] ?? '<html></html>' });
  if (repeatJobs.length === 3 && repeatCalls === 3 && !boardTruncation(repeatJobs)) pass('deutschebahn.fetch() walks past a page that partly repeats earlier hits, and ends on a page of only repeats');
  else fail(`deutschebahn.fetch() repeat-page walk wrong: ${repeatJobs.length} jobs after ${repeatCalls} calls`);

  // No page or job cap (the old walk stopped at MAX_JOBS 1000 after the first
  // page, and at 5 pages): a 15,500-posting board (16 pages, 3x the old page
  // cap, 15x the job cap) is read whole and ends on its short last page.
  {
    const TOTAL = 15_500;
    const countHdr = (n) => `<div class="h1 o-searchpage__result-count"><span class="result-count" data-count="${n}">${n} Stellen</span></div>`;
    const bigPage = (page) => '<html>' + countHdr(TOTAL) + Array.from({ length: Math.max(0, Math.min(PAGE_SIZE, TOTAL - page * PAGE_SIZE)) }, (_, i) => dbHit(String(1_000_000 + page * PAGE_SIZE + i), `Job ${page}-${i}`, 'Berlin, Deutschland')).join('') + '</html>';
    let bigCalls = 0;
    const warns = [];
    const { warn, error } = console;
    console.warn = (m) => warns.push(String(m));
    console.error = (m) => warns.push(String(m));
    let big;
    let sampled;
    let probed;
    let probeCalls = 0;
    let sampleCalls = 0;
    try {
      big = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, { sleep: async () => {}, fetchText: async (u) => { bigCalls++; return bigPage(Number(u.match(/pageNum=(\d+)/)[1])); } });
      if (big.length === TOTAL && new Set(big.map((j) => j.url)).size === TOTAL && bigCalls === 16 && warns.length === 0 && !boardTruncation(big)) pass('deutschebahn.fetch() reads a 15,500-posting board whole (16 pages), unreported');
      else fail(`deutschebahn.fetch() big board: ${big.length} jobs, ${bigCalls} calls, warns=${JSON.stringify(warns)}`);
      // An entry max_jobs is an explicit sample: honoured, and reported partial (entry-limit).
      sampled = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588', max_jobs: 2500 }, { sleep: async () => {}, fetchText: async (u) => { sampleCalls++; return bigPage(Number(u.match(/pageNum=(\d+)/)[1])); } });
      if (sampled.length === 2500 && sampleCalls === 3 && boardTruncation(sampled)?.reason === 'entry-limit' && warns.some((w) => /Deutsche Bahn partly read \(entry-limit/.test(w))) pass('deutschebahn.fetch() entry max_jobs is a reported partial read (entry-limit)');
      else fail(`deutschebahn.fetch() entry max_jobs: ${sampled.length} jobs, ${sampleCalls} calls, t=${JSON.stringify(boardTruncation(sampled))}`);
      warns.length = 0;
      probed = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, { maxPages: 1, sleep: async () => {}, fetchText: async (u) => { probeCalls++; return bigPage(Number(u.match(/pageNum=(\d+)/)[1])); } });
      if (probed.length === PAGE_SIZE && probeCalls === 1 && warns.length === 0 && !boardTruncation(probed)) pass('deutschebahn.fetch() probe on a big board reads one page, unreported');
      else fail(`deutschebahn.fetch() big-board probe: ${probed.length} jobs, ${probeCalls} calls, warns=${JSON.stringify(warns)}`);
    } finally {
      console.warn = warn;
      console.error = error;
    }
  }
  // An empty query sorted by `score` renders a results-less shell, so every
  // page must sort by publication date instead.
  if (dbSeen.every((u) => u.includes('sort=pubExternalDate_tdt') && !u.includes('sort=score'))) pass('deutschebahn.fetch() sorts by pubExternalDate_tdt, never score');
  else fail(`deutschebahn.fetch() sort wrong: ${JSON.stringify(dbSeen.map((u) => u.match(/sort=[^&]*/)?.[0]))}`);

  // parseResultCount — reads the results header, German thousands separator.
  const countHtml = (n) => `<div class="h1 o-searchpage__result-count"><span class="result-count" data-count="${n}">${n} Stellen</span> zu deinen Suchkriterien gefunden</div>`;
  if (dbModule.parseResultCount(countHtml('3.596')) === 3596 && dbModule.parseResultCount(countHtml('0')) === 0) pass('deutschebahn.parseResultCount() parses data-count incl. the thousands separator');
  else fail(`deutschebahn.parseResultCount() wrong: ${dbModule.parseResultCount(countHtml('3.596'))}, ${dbModule.parseResultCount(countHtml('0'))}`);
  if (dbModule.parseResultCount('<html>shell</html>') === null && dbModule.parseResultCount(undefined) === null) pass('deutschebahn.parseResultCount() returns null without a results header');
  else fail('deutschebahn.parseResultCount() should return null without a results header');

  // An empty first page: a genuinely empty search (data-count="0") is [],
  // while a page with no results section or a positive count with no parsed
  // hit throws instead of reading as "DB has no jobs".
  const firstPageOutcome = async (html) => {
    const ctx = { sleep: async () => {}, fetchText: async () => html };
    try {
      const jobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, ctx);
      return { jobs };
    } catch (e) {
      return { error: e.message };
    }
  };
  const emptyBoard = await firstPageOutcome(`<html>${countHtml('0')}<h3>Keine passenden Treffer</h3></html>`);
  if (Array.isArray(emptyBoard.jobs) && emptyBoard.jobs.length === 0) pass('deutschebahn.fetch() returns [] for a genuinely empty search (data-count="0")');
  else fail(`deutschebahn.fetch() empty search wrong: ${JSON.stringify(emptyBoard)}`);
  const shell = await firstPageOutcome('<html><main data-maintenance-mode="false"><h1>Suche</h1></main></html>');
  if (shell.error?.includes('results shell')) pass('deutschebahn.fetch() throws when the first page has no results section');
  else fail(`deutschebahn.fetch() should throw on a results-less first page, got: ${JSON.stringify(shell)}`);
  const markupDrift = await firstPageOutcome(`<html>${countHtml('3.596')}<div class="renamed-hit">x</div></html>`);
  if (markupDrift.error?.includes('3596 postings')) pass('deutschebahn.fetch() throws when the count is positive but no hit parses');
  else fail(`deutschebahn.fetch() should throw on a positive count with no hits, got: ${JSON.stringify(markupDrift)}`);

  // Posting-shaped links the hit selector no longer matches: a renamed hit
  // class keeps the `?jobId=` href, so a zero-count first page carrying one
  // and a later page carrying one both throw instead of ending the walk.
  const driftedHit = (id) => `<a href="/de-de/Suche/Job-1396${id}?jobId=${id}" class="m-renamed-hit" data-job-id="${id}"><span>Job ${id}</span></a>`;
  const zeroWithLinks = await firstPageOutcome(`<html>${countHtml('0')}${driftedHit('900001')}</html>`);
  if (zeroWithLinks.error?.includes('posting links')) pass('deutschebahn.fetch() rejects a data-count="0" first page that still carries posting links');
  else fail(`deutschebahn.fetch() should throw on a zero-count page with posting links, got: ${JSON.stringify(zeroWithLinks)}`);
  let laterCalls = 0;
  const laterCtx = { sleep: async () => {}, fetchText: async () => (++laterCalls === 1 ? fullPage(['630365', '631112']) : `<html>${countHtml('3.596')}${driftedHit('900002')}</html>`) };
  let laterError = null;
  try {
    await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, laterCtx);
  } catch (e) {
    laterError = e.message;
  }
  if (laterError?.includes('posting links') && laterCalls === 2) pass('deutschebahn.fetch() throws when a later page carries posting links but no hit parses');
  else fail(`deutschebahn.fetch() should throw on unparsed posting links past page 0, got error=${JSON.stringify(laterError)} calls=${laterCalls}`);

  // A renamed hit beside a parsed one: the parsed row stands and the gap warns.
  const mixedHtml = '<html>' + dbHit('630365', 'Teilprojektleiter:in Tunnel / Logistik', 'München, Deutschland') + driftedHit('900003') + '</html>';
  if (dbModule.countMissedPostingLinks(mixedHtml) === 1 && dbModule.countMissedPostingLinks(dbHtml) === 0 && dbModule.countMissedPostingLinks(undefined) === 0) pass('deutschebahn.countMissedPostingLinks() counts posting links no hit anchor carries');
  else fail(`deutschebahn.countMissedPostingLinks() wrong: ${dbModule.countMissedPostingLinks(mixedHtml)}, ${dbModule.countMissedPostingLinks(dbHtml)}`);
  const mixedWarnings = [];
  const mixedOrigWarn = console.warn;
  console.warn = (msg) => mixedWarnings.push(String(msg));
  let mixedJobs;
  try {
    mixedJobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, { sleep: async () => {}, fetchText: async () => mixedHtml });
  } finally {
    console.warn = mixedOrigWarn;
  }
  if (mixedJobs?.length === 1 && mixedWarnings.length === 1 && mixedWarnings[0].includes('1 posting(s) no hit anchor carries')) pass('deutschebahn.fetch() keeps parsed hits and warns when a posting link has no hit anchor');
  else fail(`deutschebahn.fetch() mixed-page wrong: ${JSON.stringify({ jobs: mixedJobs?.length, warnings: mixedWarnings })}`);

  // An empty later page: inside the reported total it is a truncated walk
  // (partials kept, warned); at/after the total or without a count it is
  // the natural end of the board (no warning).
  const laterEmpty = async (secondPage) => {
    const warnings = [];
    const { warn: origWarn, error: origError } = console;
    console.warn = (msg) => warnings.push(String(msg));
    console.error = (msg) => warnings.push(String(msg)); // reportWalks' partly-read line carries the provider's detail
    try {
      let calls = 0;
      const ctx = { sleep: async () => {}, fetchText: async () => (++calls === 1 ? fullPage(['630365', '631112']) : secondPage) };
      const jobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, ctx);
      return { jobs, warnings };
    } finally {
      console.warn = origWarn;
      console.error = origError;
    }
  };
  const truncated = await laterEmpty(`<html>${countHtml('3.596')}</html>`);
  if (truncated.jobs.length === 2 && truncated.warnings.length === 1 && truncated.warnings[0].includes('3596 postings reported') && !truncated.warnings[0].includes('provider bug')) pass('deutschebahn.fetch() keeps partials and warns when a page inside the reported total is empty');
  else fail(`deutschebahn.fetch() truncated walk wrong: ${JSON.stringify(truncated)}`);
  // Each warned stop is also marked, so scan.mjs logs the board partial, not reachable.
  if (truncated.jobs.truncated?.reason === 'source-reports-more' && truncated.jobs.truncated.fetched === 2) pass('deutschebahn.fetch() marks the board partial when a page inside the reported total is empty');
  else fail(`deutschebahn.fetch() empty page inside the total: truncated = ${JSON.stringify(truncated.jobs.truncated)}`);
  const endOfBoard = await laterEmpty(`<html>${countHtml('2')}</html>`);
  if (endOfBoard.jobs.length === 2 && endOfBoard.warnings.length === 0) pass('deutschebahn.fetch() ends silently when the offset reached the reported total');
  else fail(`deutschebahn.fetch() natural end wrong: end=${JSON.stringify(endOfBoard)}`);
  if (endOfBoard.jobs.truncated === undefined) pass('deutschebahn.fetch() leaves a board that ended on its own unmarked');
  else fail(`deutschebahn.fetch() natural end was marked: end=${JSON.stringify(endOfBoard.jobs.truncated)}`);
  // A later page that is the results shell (no hits, no count: db.jobs blanks
  // a page holding a posting it can't render) is not the end of the board:
  // that page's postings went unread, so the walk is kept and reported partial.
  const noCount = await laterEmpty('<html><h1>Suche</h1></html>');
  if (noCount.jobs.length === 2 && noCount.warnings.length === 1 && noCount.warnings[0].includes('results shell') && !noCount.warnings[0].includes('provider bug') && boardTruncation(noCount.jobs)?.reason === 'unrendered-page') pass('deutschebahn.fetch() keeps partials and reports a blanked (shell) later page as a partial read');
  else fail(`deutschebahn.fetch() shell page wrong: ${JSON.stringify({ jobs: noCount.jobs.length, warnings: noCount.warnings, t: boardTruncation(noCount.jobs) })}`);

  // An entry max_pages is an explicit sample: it stops the walk even though
  // every page keeps returning fresh ids, and is reported partial (entry-limit).
  const captureWarnings = async (fn) => {
    const warnings = [];
    const { warn: origWarn, error: origError } = console;
    console.warn = (msg) => warnings.push(String(msg));
    console.error = (msg) => warnings.push(String(msg));
    try {
      return { ...(await fn()), warnings };
    } finally {
      console.warn = origWarn;
      console.error = origError;
    }
  };
  let capCalls = 0;
  const capCtx = { sleep: async () => {}, fetchText: async () => { capCalls++; return fullPage([String(700100 + capCalls)]); } };
  const capped = await captureWarnings(async () => ({ jobs: await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588', max_pages: 3 }, capCtx) }));
  if (capped.jobs.length === 3 && capCalls === 3) pass('deutschebahn.fetch() honors entry.max_pages and stops even with more pages available');
  else fail(`deutschebahn.fetch() max_pages cap wrong: ${capped.jobs.length} jobs after ${capCalls} calls`);
  if (capped.warnings.length === 1 && /partly read \(entry-limit/.test(capped.warnings[0])) pass('deutschebahn.fetch() warns when an entry max_pages cuts the walk');
  else fail(`deutschebahn.fetch() cap warning wrong: ${JSON.stringify(capped.warnings)}`);
  if (capped.jobs.truncated?.reason === 'entry-limit' && capped.jobs.truncated.fetched === 3) pass('deutschebahn.fetch() marks the board partial (entry-limit) when an entry max_pages cuts the walk');
  else fail(`deutschebahn.fetch() max_pages cut: truncated = ${JSON.stringify(capped.jobs.truncated)}`);
  // The health probe (ctx.maxPages: 1) reads one page, warns nothing and leaves
  // the board unmarked, also on a max_pages: 1 entry, where the probe's page is
  // the entry's last too (#7180).
  for (const probeEntry of [{}, { max_pages: 1 }]) {
    let probeCalls = 0;
    const probeCtx = { maxPages: 1, sleep: async () => {}, fetchText: async () => { probeCalls++; return fullPage([String(700300 + probeCalls)]); } };
    const probed = await captureWarnings(async () => ({ jobs: await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588', ...probeEntry }, probeCtx) }));
    const label = JSON.stringify(probeEntry);
    if (probeCalls === 1 && probed.warnings.length === 0 && probed.jobs.truncated === undefined) pass(`deutschebahn.fetch() reads one page under a ctx.maxPages: 1 probe and reports no cut (entry ${label})`);
    else fail(`deutschebahn.fetch() probe on entry ${label}: ${probeCalls} calls, warnings ${JSON.stringify(probed.warnings)}, truncated ${JSON.stringify(probed.jobs.truncated)}`);
  }
  // A reported total is never proof of the end (backends overstate and clamp
  // it): an entry max_pages that stops on a full page is reported, whatever
  // the total says.
  const coveredPage = (id) => fullPage([id]).replace('</html>', `${countHtml('2.500')}</html>`);
  let coveredCalls = 0;
  const covered = await captureWarnings(async () => ({ jobs: await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588', max_pages: 3 }, { sleep: async () => {}, fetchText: async () => coveredPage(String(700150 + ++coveredCalls)) }) }));
  if (covered.jobs.length === 3 && coveredCalls === 3 && covered.jobs.truncated?.reason === 'entry-limit') pass('deutschebahn.fetch() reports an entry max_pages stop on a full page even when the reported total looks covered');
  else fail(`deutschebahn.fetch() covered-cap wrong: ${JSON.stringify({ jobs: covered.jobs.length, warnings: covered.warnings, t: covered.jobs.truncated })}`);

  // A later page that exhausts its retries keeps the pages already collected
  // and warns; under a liveness probe (ctx.maxPages) the rejection propagates.
  const laterFailure = (probe) => {
    let calls = 0;
    return {
      sleep: async () => {},
      // A probe that reads two pages, so the failing page 1 is inside it.
      ...(probe ? { maxPages: 2 } : {}),
      fetchText: async () => {
        calls++;
        if (calls === 1) return fullPage(['630365', '631112']);
        const err = new Error('Not Found');
        err.status = 404;
        throw err;
      },
    };
  };
  const partial = await captureWarnings(async () => ({ jobs: await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, laterFailure(false)) }));
  if (partial.jobs.length === 2 && partial.warnings.length === 1 && /partly read \(fetch-error/.test(partial.warnings[0]) && !partial.warnings[0].includes('raise max_pages')) pass('deutschebahn.fetch() keeps partials and warns when a later page fails');
  else fail(`deutschebahn.fetch() later-page failure wrong: ${JSON.stringify({ jobs: partial.jobs.length, warnings: partial.warnings })}`);
  if (partial.jobs.truncated?.reason === 'fetch-error' && partial.jobs.truncated.fetched === 2) pass('deutschebahn.fetch() marks the board partial when a later page fails');
  else fail(`deutschebahn.fetch() later-page failure: truncated = ${JSON.stringify(partial.jobs.truncated)}`);
  let probeError = null;
  try {
    await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, laterFailure(true));
  } catch (e) {
    probeError = e;
  }
  if (probeError?.status === 404) pass('deutschebahn.fetch() propagates a later-page failure unwrapped under ctx.maxPages');
  else fail(`deutschebahn.fetch() should rethrow under ctx.maxPages, got: ${JSON.stringify(probeError?.message)}`);

  // A transient (no-status) fetch failure is retried via fetchTextWithRetry;
  // the walk recovers instead of dying on a single flaky page.
  let retryCalls = 0;
  const retryCtx = {
    sleep: async () => {},
    fetchText: async () => {
      retryCalls++;
      if (retryCalls === 1) throw new Error('This operation was aborted');
      return dbHit('800001', 'Retried Job', 'Berlin, Deutschland'); // short page: the walk ends here
    },
  };
  const retriedJobs = await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, retryCtx);
  if (retriedJobs.length === 1 && retryCalls === 2) pass('deutschebahn.fetch() retries a transient failure and recovers');
  else fail(`deutschebahn.fetch() retry wrong: ${retriedJobs.length} jobs after ${retryCalls} calls`);

  // A deterministic (non-transient) failure — a 4xx other than 429 — must NOT
  // be retried: it is the server telling us the request itself is wrong.
  let noRetryCalls = 0;
  const noRetryCtx = {
    sleep: async () => {},
    fetchText: async () => {
      noRetryCalls++;
      const err = new Error('Not Found');
      err.status = 404;
      throw err;
    },
  };
  let dbThrew = false;
  try {
    await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, noRetryCtx);
  } catch {
    dbThrew = true;
  }
  if (dbThrew && noRetryCalls === 1) pass('deutschebahn.fetch() does not retry a non-429 4xx');
  else fail(`deutschebahn.fetch() should fail fast on a 404, got threw=${dbThrew} calls=${noRetryCalls}`);

  // A non-positive/non-integer max_pages is no limit at all: the walk still
  // runs to the board's own end (never collapses to zero pages).
  let fallbackCalls = 0;
  const fallbackCtx = { sleep: async () => {}, fetchText: async () => { fallbackCalls++; return fallbackCalls <= 7 ? fullPage([String(700200 + fallbackCalls)]) : `<html>${countHtml('7')}</html>`; } };
  const { jobs: fallbackJobs } = await captureWarnings(async () => ({ jobs: await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588', max_pages: 0 }, fallbackCtx) }));
  if (fallbackJobs.length === 7 && fallbackCalls === 8 && !boardTruncation(fallbackJobs)) pass('deutschebahn.fetch() ignores a non-positive max_pages and reads to the end');
  else fail(`deutschebahn.fetch() max_pages fallback wrong: ${fallbackJobs.length} jobs after ${fallbackCalls} calls`);
  {
    // Progress is judged on the raw hit anchors (providers/_paginate.mjs): a full
    // page that repeats every parsed posting around one new untitled hit is not
    // a repeated page, so the next page is still read.
    const first = Array.from({ length: PAGE_SIZE }, (_, i) => String(810000 + i));
    const pages = [
      '<html>' + first.map((id) => dbHit(id, `Job ${id}`, 'Berlin, Deutschland')).join('') + '</html>',
      '<html>' + first.slice(1).map((id) => dbHit(id, `Job ${id}`, 'Berlin, Deutschland')).join('') + dbHit('819999', '', 'Berlin, Deutschland') + '</html>',
      '<html>' + dbHit('820001', 'Job last', 'Berlin, Deutschland') + '</html>',
    ];
    let calls = 0;
    const { jobs: progJobs } = await captureWarnings(async () => ({ jobs: await db.fetch({ name: 'Deutsche Bahn', api: 'https://db.jobs/service/search/de-de/5441588' }, { sleep: async () => {}, fetchText: async () => pages[calls++] }) }));
    if (calls === 3 && progJobs.some((j) => /Job last/.test(j.title))) pass('deutschebahn.fetch() keeps walking past a page whose only new hit is untitled (raw anchor progress)');
    else fail(`deutschebahn.fetch() raw anchor progress: ${calls} calls, ${progJobs.length} jobs`);
  }
} catch (e) {
  fail(`deutschebahn provider tests crashed: ${e.message}`);
}
