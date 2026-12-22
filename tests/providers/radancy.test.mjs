// tests/providers/radancy.test.mjs — Radancy (TalentBrew) SSR search-results parser.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — radancy (TalentBrew SSR search-results parser)');
try {
  const radancyModule = await import(pathToFileURL(join(ROOT, 'providers/radancy.mjs')).href);
  const radancy = radancyModule.default;
  const { resolveListUrl: radListUrl, parseResults } = radancyModule;

  if (radancy.id === 'radancy') pass('radancy.id is "radancy"');
  else fail(`radancy.id is ${JSON.stringify(radancy.id)}`);

  // resolveListUrl — keeps explicit search-jobs URLs, defaults to /{lang}.
  if (radListUrl({ api: 'https://careers.munichre.com/en/search-jobs' }) === 'https://careers.munichre.com/en/search-jobs') pass('radancy.resolveListUrl() keeps an explicit search-jobs URL');
  else fail('radancy.resolveListUrl() should keep the search-jobs URL');
  if (radListUrl({ careers_url: 'https://careers.munichre.com/de/some-page' }) === 'https://careers.munichre.com/de/search-jobs') pass('radancy.resolveListUrl() defaults to /{lang}/search-jobs');
  else fail(`radancy.resolveListUrl() default wrong: ${radListUrl({ careers_url: 'https://careers.munichre.com/de/some-page' })}`);
  // An `http:` entry is upgraded, not fetched in the clear: this list page is
  // what the whole board is read from, and every sibling adapter treats its
  // board URL as https (softgarden, rheinmetall).
  if (radListUrl({ careers_url: 'http://careers.munichre.com/de/some-page' }) === 'https://careers.munichre.com/de/search-jobs') pass('radancy.resolveListUrl() upgrades an http: board URL to https');
  else fail(`radancy.resolveListUrl() should upgrade http: to https, got ${radListUrl({ careers_url: 'http://careers.munichre.com/de/some-page' })}`);
  if (radListUrl({ api: 'http://careers.munichre.com/en/search-jobs' }) === 'https://careers.munichre.com/en/search-jobs') pass('radancy.resolveListUrl() upgrades an http: explicit search-jobs URL to https');
  else fail(`radancy.resolveListUrl() should upgrade the explicit http: search-jobs URL, got ${radListUrl({ api: 'http://careers.munichre.com/en/search-jobs' })}`);

  // detect — never auto-claims (branded hosts, wire explicitly).
  if (radancy.detect({ careers_url: 'https://careers.munichre.com/en/search-jobs' }) === null) pass('radancy.detect() returns null (explicit wiring only)');
  else fail('radancy.detect() should not auto-claim');

  // parseResults — the tricky part: anchor on the STABLE generic class prefix,
  // read title + location within one <li>, resolve the relative href.
  const card = (id, title, loc) =>
    '<li class="search-results-list__item job-list-01-list__item">' +
    '<div class="search-results-list__content">' +
    `<h5 class="search-results-list__job-title"><a class="search-results-list__job-link job-card-brand-hover--x" href="/en/job/city/${id}-slug/3193/${id}" data-job-id="${id}" id="job-${id}">${title}</a></h5>` +
    `<ul class="search-results-list__job-info-list"><li class="search-results-list__job-info job-list-01-list__job-info--location"><i class="icon"></i> <span>${loc}</span> </li></ul>` +
    '</li>';
  const html = '<html>' + card('40548453568', 'Innendienst f&#252;r Versicherungsagentur', 'Bingen am Rhein, Germany') + card('40546200896', 'Category Manager', 'London, United Kingdom') + '</html>';
  const rows = parseResults(html, 'https://careers.munichre.com');
  if (rows.length === 2) pass('radancy.parseResults() yields one row per search-results item');
  else fail(`radancy.parseResults() returned ${rows.length}, expected 2`);
  if (rows[0]?.title === 'Innendienst für Versicherungsagentur') pass('radancy.parseResults() decodes entities in titles');
  else fail(`radancy.parseResults() title wrong: ${JSON.stringify(rows[0]?.title)}`);
  if (rows[0]?.url === 'https://careers.munichre.com/en/job/city/40548453568-slug/3193/40548453568' && rows[0]?.location === 'Bingen am Rhein, Germany') pass('radancy.parseResults() builds absolute URLs and extracts the location span');
  else fail(`radancy.parseResults() url/loc wrong: ${JSON.stringify(rows[0])}`);
  if (parseResults('<html>no items</html>', 'https://x').length === 0 && parseResults(undefined, 'https://x').length === 0) pass('radancy.parseResults() returns [] for item-less / non-string input');
  else fail('radancy.parseResults() should return [] without items');

  // decodeEntities (exercised via parseResults) — a malformed/out-of-range
  // numeric entity (a lone surrogate half) must degrade to the literal text,
  // never throw RangeError and abort the whole parse.
  const badEntityCard = card('999', 'Bad&#xD800;Entity', 'Berlin, Germany');
  const badRows = parseResults('<html>' + badEntityCard + '</html>', 'https://careers.munichre.com');
  if (badRows.length === 1 && badRows[0].title === 'Bad&#xD800;Entity') pass('radancy.parseResults() tolerates an invalid numeric entity (no RangeError crash)');
  else fail(`radancy.parseResults() should degrade a malformed entity to literal text, got: ${JSON.stringify(badRows)}`);

  // fetch — paginates ?p=N; a page shorter than page 1 is the board's last.
  const radPages = [html, '<html>' + card('111', 'C', 'Kiel, Germany') + '</html>', '<html></html>'];
  let radCalls = 0;
  const radSeen = [];
  const radCtx = { sleep: async () => {}, fetchText: async (url) => { radSeen.push(url); return radPages[radCalls++] ?? '<html></html>'; } };
  const radJobs = await radancy.fetch({ name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' }, radCtx);
  if (radJobs.length === 3 && radCalls === 2) pass('radancy.fetch() paginates and stops on a page shorter than page 1');
  else fail(`radancy.fetch() returned ${radJobs.length} jobs after ${radCalls} calls`);
  if (radJobs.truncated === undefined) pass('radancy.fetch() leaves an HTML walk that reached its short last page unmarked');
  else fail(`radancy.fetch() natural HTML end was marked: ${JSON.stringify(radJobs.truncated)}`);
  if (radSeen[0]?.endsWith('?p=1') && radSeen[1]?.endsWith('?p=2')) pass('radancy.fetch() pages via ?p=N (1-based)');
  else fail(`radancy.fetch() paged wrong: ${JSON.stringify(radSeen)}`);

  // fetch — a mid-scan failure preserves jobs already collected, never
  // discards earlier pages.
  // Non-retryable (a definitive 404, not a transient 5xx/network blip) — this
  // test is about partial-page preservation, not about how many times
  // fetchTextWithRetry itself attempts a retryable failure.
  let partialCalls = 0;
  const partialCtx = {
    sleep: async () => {},
    fetchText: async () => {
      partialCalls++;
      if (partialCalls === 1) return html; // 2 jobs
      const err = new Error('network blip on page 2');
      err.status = 404;
      throw err;
    },
  };
  const partialJobs = await radancy.fetch({ name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' }, partialCtx);
  if (partialJobs.length === 2 && partialCalls === 2) pass('radancy.fetch() preserves jobs from earlier pages when a later page fetch throws');
  else fail(`radancy.fetch() partial-failure handling wrong: ${partialJobs.length} jobs after ${partialCalls} calls`);
  // Partly read, so the result says so: scan.mjs logs the board partial, not reachable.
  if (partialJobs.truncated?.reason === 'fetch-error' && partialJobs.truncated.fetched === 2) pass('radancy.fetch() marks the board partial when a later HTML page fails');
  else fail(`radancy.fetch() later HTML page failure: truncated = ${JSON.stringify(partialJobs.truncated)}`);

  // Pagination ends only on proof of the board's end, never on a count. The old
  // provider stopped at 200 pages and, silently, at a 2,000-posting default.
  // Entry max_pages / max_jobs are an explicit sample, reported entry-limit.
  const htmlPage = (n, size) => '<html>' + Array.from({ length: size }, (_, i) => card(String(5000 + n * 100 + i), `Role ${n}-${i}`, 'Berlin, Germany')).join('') + '</html>';
  const htmlWalk = async (entryExtra, { size = 15, ...ctxExtra } = {}) => {
    const calls = [];
    const lines = [];
    const origError = console.error;
    console.error = (m) => lines.push(String(m));
    try {
      const jobs = await radancy.fetch(
        { name: 'HtmlWalk', api: 'https://careers.munichre.com/en/search-jobs', ...entryExtra },
        {
          sleep: async () => {},
          fetchText: async (url) => {
            calls.push(url);
            const p = Number(new URL(url).searchParams.get('p'));
            return htmlPage(p, typeof size === 'function' ? size(p) : size);
          },
          ...ctxExtra,
        },
      );
      return { jobs, calls: calls.length, lines };
    } finally {
      console.error = origError;
    }
  };
  // (a) 6,005 postings on the HTML transport: 401 pages, twice the old 200-page cap, read whole.
  const bigHtml = await htmlWalk({}, { size: (p) => Math.max(0, Math.min(15, 6005 - (p - 1) * 15)) });
  if (bigHtml.jobs.length === 6005 && bigHtml.calls === 401 && !boardTruncation(bigHtml.jobs) && bigHtml.lines.length === 0) {
    pass('radancy.fetch() reads a 6,005-posting HTML board whole (401 pages, ends on the short page, not reported partial)');
  } else {
    fail(`radancy.fetch() big HTML board: ${bigHtml.jobs.length} jobs, ${bigHtml.calls} pages, truncated = ${JSON.stringify(boardTruncation(bigHtml.jobs))}, warnings ${JSON.stringify(bigHtml.lines.slice(0, 3))}`);
  }
  // An exact multiple of the page size ends on the empty page after it.
  const exactHtml = await htmlWalk({}, { size: (p) => (p <= 200 ? 15 : 0) });
  if (exactHtml.jobs.length === 3000 && exactHtml.calls === 201 && !boardTruncation(exactHtml.jobs)) {
    pass('radancy.fetch() ends an exact-multiple HTML board on the empty page after it');
  } else {
    fail(`radancy.fetch() exact-multiple HTML board: ${exactHtml.jobs.length} jobs, ${exactHtml.calls} pages`);
  }
  // (c) entry max_jobs / max_pages: an explicit sample, reported entry-limit.
  const overshot = await htmlWalk({ max_jobs: 20 });
  if (overshot.jobs.length === 20 && overshot.calls === 2 && overshot.jobs.truncated?.reason === 'entry-limit' && overshot.jobs.truncated.fetched === 20
      && overshot.lines.some((l) => /partly read \(entry-limit, 20 read\)/.test(l))) {
    pass('radancy.fetch() honours max_jobs on the HTML walk as a reported entry-limit (returned count, not the pre-slice buffer)');
  } else {
    fail(`radancy.fetch() HTML max_jobs: ${overshot.jobs.length} jobs, ${overshot.calls} pages, truncated = ${JSON.stringify(overshot.jobs.truncated)}, warnings ${JSON.stringify(overshot.lines)}`);
  }
  const pageCapped = await htmlWalk({ max_pages: 2 });
  if (pageCapped.jobs.length === 30 && pageCapped.calls === 2 && pageCapped.jobs.truncated?.reason === 'entry-limit' && pageCapped.jobs.truncated.fetched === 30
      && pageCapped.lines.some((l) => /partly read \(entry-limit/.test(l))) {
    pass('radancy.fetch() honours max_pages on the HTML walk as a reported entry-limit');
  } else {
    fail(`radancy.fetch() HTML max_pages: ${pageCapped.jobs.length} jobs, ${pageCapped.calls} pages, truncated = ${JSON.stringify(pageCapped.jobs.truncated)}, warnings ${JSON.stringify(pageCapped.lines)}`);
  }
  // A board that ends before the entry's limit is whole: unmarked and silent.
  const endsFirst = await htmlWalk({ max_pages: 5, max_jobs: 100 }, { size: (p) => (p === 1 ? 15 : p === 2 ? 2 : 0) });
  if (endsFirst.jobs.length === 17 && endsFirst.calls === 2 && endsFirst.jobs.truncated === undefined && endsFirst.lines.length === 0) {
    pass('radancy.fetch() leaves an HTML board that ends before max_pages/max_jobs unmarked and silent');
  } else {
    fail(`radancy.fetch() HTML board ending before its limit: ${endsFirst.jobs.length} jobs, ${endsFirst.calls} pages, truncated = ${JSON.stringify(endsFirst.jobs.truncated)}, warnings ${JSON.stringify(endsFirst.lines)}`);
  }
  // Fullness counts the cards the source sent: one malformed card (no title)
  // does not make a full page look short, so the walk goes on past it.
  const malformedCalls = [];
  const malformed = await radancy.fetch({ name: 'HtmlWalk', api: 'https://careers.munichre.com/en/search-jobs' }, {
    sleep: async () => {},
    fetchText: async (url) => {
      malformedCalls.push(url);
      const p = Number(new URL(url).searchParams.get('p'));
      if (p === 2) return '<html>' + Array.from({ length: 14 }, (_, i) => card(String(7000 + i), `Role M${i}`, 'Berlin, Germany')).join('') + card('7099', '', 'Berlin, Germany') + '</html>';
      return htmlPage(p, p <= 3 ? 15 : 0);
    },
  });
  if (malformed.length === 44 && malformedCalls.length === 4 && malformed.truncated === undefined) {
    pass('radancy.fetch() reads past a full HTML page that holds one malformed card');
  } else {
    fail(`radancy.fetch() full page with a malformed card: ${malformed.length} jobs, ${malformedCalls.length} pages, truncated = ${JSON.stringify(malformed.truncated)}`);
  }
  // A later page whose cards are all present but none parse is a markup
  // change: the walk keeps what it read, reported partial, never a clean end.
  {
    const lines = [];
    const origError = console.error;
    console.error = (m) => lines.push(String(m));
    let drift;
    try {
      drift = await radancy.fetch({ name: 'HtmlWalk', api: 'https://careers.munichre.com/en/search-jobs' }, {
        sleep: async () => {},
        fetchText: async (url) => {
          const p = Number(new URL(url).searchParams.get('p'));
          if (p === 2) return '<html>' + Array.from({ length: 15 }, (_, i) => card(String(8000 + i), '', 'Berlin, Germany')).join('') + '</html>';
          return htmlPage(p, 15);
        },
      });
    } finally { console.error = origError; }
    if (drift.length === 15 && boardTruncation(drift)?.reason === 'malformed-page' && lines.some((l) => /partly read/.test(l))) pass('radancy.fetch() reports a later page of unparseable cards as a partial read, not an empty page');
    else fail(`radancy.fetch() unparseable later page: ${drift.length} jobs, truncated = ${JSON.stringify(boardTruncation(drift))}`);
  }
  // The documented result window: an empty fragment page exactly at offset
  // 10,000, on a board claiming more, is reported 'source-window'; an empty
  // page anywhere else (or on a board claiming no more) is a natural end.
  {
    const fragCard = (n) => card(String(900000 + n), `Role ${n}`, 'Berlin, Germany');
    const windowWalk = async (claimed, lastFull) => {
      const lines = [];
      const origError = console.error;
      console.error = (m) => lines.push(String(m));
      try {
        const jobs = await radancy.fetch({ name: 'Big', careers_url: 'https://careers.unitedhealthgroup.com/search-jobs' }, {
          sleep: async () => {},
          fetchText: async () => { throw new Error('the HTML transport must not be used'); },
          fetchJson: async (url) => {
            const p = Number(new URL(url).searchParams.get('CurrentPage'));
            const head = `<section id="search-results" data-total-results="${claimed}" data-total-pages="${Math.ceil(claimed / 100)}"></section>`;
            if (p > lastFull) return { results: head, hasJobs: false };
            return { results: head + Array.from({ length: 100 }, (_, i) => fragCard((p - 1) * 100 + i)).join(''), hasJobs: true };
          },
        });
        return { jobs, lines };
      } finally { console.error = origError; }
    };
    const win = await windowWalk(22_900, 100);
    if (win.jobs.length === 10_000 && boardTruncation(win.jobs)?.reason === 'source-window' && win.lines.some((l) => /source-window/.test(l))) pass('radancy.fetch() reports the empty page at the 10,000 result window, on a board claiming more, as source-window');
    else fail(`radancy.fetch() result window: ${win.jobs.length} jobs, truncated = ${JSON.stringify(boardTruncation(win.jobs))}`);
    const exact = await windowWalk(10_000, 100);
    if (exact.jobs.length === 10_000 && !boardTruncation(exact.jobs)) pass('radancy.fetch() ends a board of exactly 10,000 cleanly at the window (claims no more)');
    else fail(`radancy.fetch() exact 10,000 board: truncated = ${JSON.stringify(boardTruncation(exact.jobs))}`);
    const early = await windowWalk(22_900, 40);
    if (early.jobs.length === 4_000 && !boardTruncation(early.jobs)) pass('radancy.fetch() treats an empty page away from the window as a natural end even when the total claims more');
    else fail(`radancy.fetch() early empty page: truncated = ${JSON.stringify(boardTruncation(early.jobs))}`);
  }
  // (b) a probe stays one page, silent.
  const probedHtml = await htmlWalk({}, { maxPages: 1 });
  if (probedHtml.calls === 1 && probedHtml.jobs.truncated === undefined && probedHtml.lines.length === 0) {
    pass('radancy.fetch() leaves a one-page HTML probe unmarked and silent');
  } else {
    fail(`radancy.fetch() HTML probe: ${probedHtml.calls} pages, truncated = ${JSON.stringify(probedHtml.jobs.truncated)}, warnings ${JSON.stringify(probedHtml.lines)}`);
  }

  // A FIRST-page failure means the board is unreachable, not empty. It must
  // throw so scan/portal-health record a failure instead of "live but empty".
  let radFirstErr = null;
  try {
    await radancy.fetch(
      { name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' },
      { sleep: async () => {}, fetchText: async () => { throw new Error('tenant down'); } },
    );
  } catch (err) {
    radFirstErr = err;
  }
  if (radFirstErr?.message === 'tenant down') pass('radancy.fetch() throws when the first page fetch fails (dead board ≠ empty board)');
  else fail('radancy.fetch() swallowed a first-page failure into []');

  // fetch — stops on a page whose ids are all already-seen (server clamped
  // ?p= to the last page, or looped), NOT just on a literally empty page.
  // fresh === 0 must halt pagination without appending duplicate jobs.
  const dupPage = '<html>' + card('40548453568', 'Innendienst f&#252;r Versicherungsagentur', 'Bingen am Rhein, Germany') + '</html>';
  const dupPages = [html, dupPage, '<html>' + card('999', 'Never reached', 'X') + '</html>'];
  let dupCalls = 0;
  const dupCtx = { sleep: async () => {}, fetchText: async () => dupPages[dupCalls++] ?? '<html></html>' };
  const dupJobs = await radancy.fetch({ name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' }, dupCtx);
  if (dupJobs.length === 2 && dupCalls === 2) pass('radancy.fetch() stops when a page brings only already-seen ids (fresh === 0), without appending duplicates');
  else fail(`radancy.fetch() duplicate-page stop wrong: ${dupJobs.length} jobs after ${dupCalls} calls`);

  // ══════════════════════════════════════════════════════════════════════════
  // LEGACY markup + JSON results-fragment transport (added 2026-07-29)
  //
  // Fixtures trimmed from real responses. Both keep the sibling
  // <button class="js-save-job-btn" data-job-id="…"> that repeats the job id —
  // exactly what a naive data-job-id scan would turn into a phantom row.
  // ══════════════════════════════════════════════════════════════════════════
  const { parseLegacyResults, parseModernResults, buildFragmentUrl, readFragmentTotals } = radancyModule;

  // careers.unitedhealthgroup.com — wrapping <div>, req-number span, branded anchor class.
  const LEGACY_UHG = `
<section id="search-results" data-total-results="5889" data-total-pages="59" data-records-per-page="100">
<ul>
<li>
  <a href="/job/acton/patient-service-representative/34088/98479156752" data-job-id="98479156752"
     class="brand-facet brand-facet__optum">
    <div>
      <h2>Patient Service Representative</h2>
      <span class="job-id job-info">1062355</span>
      <span class="job-divider"> | </span>
      <span class="job-location 1">Acton, Massachusetts</span>
    </div>
  </a>
  <button type="button" class="js-save-job-btn" data-job-id="98479156752" data-org-id="34088"></button>
</li>
<li>
  <a href="/job/eden-prairie/principal-architect-interoperability/34088/98187357488" data-job-id="98187357488"
     class="brand-facet brand-facet__optum">
    <div>
      <h2>Principal Architect, Interoperability &amp; Integration</h2>
      <span class="job-id job-info">1062360</span>
      <span class="job-location 1">Eden Prairie, Minnesota</span>
    </div>
  </a>
  <button type="button" class="js-save-job-btn" data-job-id="98187357488"></button>
</li>
</ul></section>`;

  // www.kaiserpermanentejobs.org — same family, no wrapping div / class / req span.
  const LEGACY_KP = `
<section id="search-results" data-total-results="2714" data-total-pages="28">
<ul>
<li>
  <a href="/job/denver/sales-representative-ii-large-group/641/98493319104" data-job-id="98493319104">
    <h2>Sales Representative II - Large Group</h2>
    <span class="job-location">Denver, CO, Flexible, Full-time, Day</span>
  </a>
  <button type="button" class="js-save-job-btn" data-job-id="98493319104" data-org-id="641"></button>
</li>
</ul></section>`;

  // search.jobs.barclays — card layout: title in <strong> inside the anchor,
  // location as a SIBLING <div class="job-location"> after it (not inside),
  // plus a job-date block whose <span> must not be mistaken for the location.
  const LEGACY_BARCLAYS = `
<section id="search-results" data-total-results="797" data-total-pages="8" data-records-per-page="100">
<div class="list-item list-item--card fs-column fs-top round-corners bg--pale-blue-light p-1 text--black">
  <a href="/job/noida/fcs-senior-analyst/13015/101304506192" class="headline-3 job-title--link text--black" data-job-id="101304506192"><strong>FCS Senior Analyst</strong></a>
  <div class="job-location"> Noida, India</div>
  <div class="bg--white round-corners--small job-date"><img src="https://tbcdn.talentbrew.com/company/13015/v1_0/img/icons/icon-date--active-blue.svg" alt="" class="job-date--icon" /> <span>28 Sep</span></div>
</div>
<div class="list-item list-item--card fs-column fs-top round-corners bg--pale-blue-light p-1 text--black">
  <a href="/job/hong-kong/vp-quant-analyst/13015/99719476320" class="headline-3 job-title--link text--black" data-job-id="99719476320"><strong>VP Global Markets Liquid Financing Quant Analyst</strong></a>
  <div class="job-location"> Hong Kong, Hong Kong</div>
  <div class="bg--white round-corners--small job-date"><span>27 Sep</span></div>
</div>
</section>`;

  // The modern parser must be untouched by the legacy addition.
  if (parseModernResults(html, 'https://careers.munichre.com').length === 2) pass('radancy.parseModernResults() still parses the search-results-list__item markup');
  else fail('radancy.parseModernResults() regressed on modern markup');
  if (parseModernResults(LEGACY_KP, 'https://x').length === 0) pass('radancy.parseModernResults() does not claim legacy markup');
  else fail('radancy.parseModernResults() wrongly matched legacy markup');

  // Legacy: UHG.
  const uhgRows = parseLegacyResults(LEGACY_UHG, 'https://careers.unitedhealthgroup.com');
  if (uhgRows.length === 2) pass('radancy.parseLegacyResults() yields 2 UHG rows (save-job button not double-counted)');
  else fail(`radancy.parseLegacyResults() UHG count = ${uhgRows.length}: ${JSON.stringify(uhgRows)}`);
  if (uhgRows[0]?.title === 'Patient Service Representative') pass('radancy.parseLegacyResults() takes the title from <h2>, excluding the req-number span');
  else fail(`radancy.parseLegacyResults() UHG title = ${JSON.stringify(uhgRows[0]?.title)}`);
  if (uhgRows[0]?.location === 'Acton, Massachusetts') pass('radancy.parseLegacyResults() reads .job-location (tolerates the trailing " 1" class token)');
  else fail(`radancy.parseLegacyResults() UHG location = ${JSON.stringify(uhgRows[0]?.location)}`);
  if (uhgRows[0]?.url === 'https://careers.unitedhealthgroup.com/job/acton/patient-service-representative/34088/98479156752') pass('radancy.parseLegacyResults() resolves the relative href against origin');
  else fail(`radancy.parseLegacyResults() UHG url = ${JSON.stringify(uhgRows[0]?.url)}`);
  if (uhgRows[1]?.title === 'Principal Architect, Interoperability & Integration') pass('radancy.parseLegacyResults() decodes entities in legacy titles');
  else fail(`radancy.parseLegacyResults() UHG title[1] = ${JSON.stringify(uhgRows[1]?.title)}`);

  // Barclays: the location element is a sibling <div>, not a <span> inside the anchor.
  const bcRows = parseLegacyResults(LEGACY_BARCLAYS, 'https://search.jobs.barclays');
  if (bcRows.length === 2 && bcRows[0]?.title === 'FCS Senior Analyst') pass('radancy.parseLegacyResults() parses the Barclays card layout (title from <strong>)');
  else fail(`radancy.parseLegacyResults() Barclays rows = ${JSON.stringify(bcRows)}`);
  if (bcRows[0]?.location === 'Noida, India' && bcRows[1]?.location === 'Hong Kong, Hong Kong') pass('radancy.parseLegacyResults() reads a sibling <div class="job-location"> that follows the anchor');
  else fail(`radancy.parseLegacyResults() Barclays locations = ${JSON.stringify(bcRows.map(r => r.location))}`);
  if (parseModernResults(LEGACY_BARCLAYS, 'https://x').length === 0) pass('radancy.parseModernResults() does not claim the Barclays card layout');
  else fail('radancy.parseModernResults() wrongly matched Barclays markup');

  // A posting link the page hands back as an ABSOLUTE `http:` URL keeps its own
  // scheme through `new URL(href, origin)`, so upgrading the board origin alone
  // never reaches it. Both parsers must still return an https: posting URL.
  const LEGACY_ABS_HTTP = `
<ul><li>
  <a href="http://careers.unitedhealthgroup.com/job/acton/patient-service-representative/34088/98479156752" data-job-id="98479156752" class="brand-facet">
    <div><h2>Patient Service Representative</h2><span class="job-location 1">Acton, Massachusetts</span></div>
  </a>
  <button type="button" class="js-save-job-btn" data-job-id="98479156752"></button>
</li></ul>`;
  const absLegacy = parseLegacyResults(LEGACY_ABS_HTTP, 'https://careers.unitedhealthgroup.com');
  if (absLegacy.length === 1 && absLegacy[0]?.url === 'https://careers.unitedhealthgroup.com/job/acton/patient-service-representative/34088/98479156752') pass('radancy.parseLegacyResults() upgrades an absolute http: posting link to https');
  else fail(`radancy.parseLegacyResults() absolute http: link = ${JSON.stringify(absLegacy.map((r) => r.url))}`);

  const MODERN_ABS_HTTP = '<html><li class="search-results-list__item job-list-01-list__item"><div class="search-results-list__content">'
    + '<h5 class="search-results-list__job-title"><a class="search-results-list__job-link job-card-brand-hover--x" href="http://careers.munichre.com/en/job/city/40548453568-slug/3193/40548453568" data-job-id="40548453568" id="job-40548453568">Innendienst f&#252;r Versicherungsagentur</a></h5>'
    + '<ul class="search-results-list__job-info-list"><li class="search-results-list__job-info job-list-01-list__job-info--location"><i class="icon"></i> <span>Bingen am Rhein, Germany</span> </li></ul></div></li></html>';
  const absModern = parseModernResults(MODERN_ABS_HTTP, 'https://careers.munichre.com');
  if (absModern.length === 1 && absModern[0]?.url === 'https://careers.munichre.com/en/job/city/40548453568-slug/3193/40548453568') pass('radancy.parseModernResults() upgrades an absolute http: posting link to https');
  else fail(`radancy.parseModernResults() absolute http: link = ${JSON.stringify(absModern.map((r) => r.url))}`);

  // A link that is not a posting at all is not an https posting URL either, so
  // the row is skipped rather than carried into the tracker and the report.
  const MODERN_NON_HTTP = '<html><li class="search-results-list__item"><div class="search-results-list__content">'
    + '<h5 class="search-results-list__job-title"><a class="search-results-list__job-link" href="javascript:alert(1)" data-job-id="88">Not a posting</a></h5>'
    + '<ul class="search-results-list__job-info-list"><li class="search-results-list__job-info job-list-01-list__job-info--location"><i class="icon"></i> <span>Berlin, Germany</span> </li></ul></div></li></html>';
  const nonHttpModern = parseModernResults(MODERN_NON_HTTP, 'https://careers.munichre.com');
  if (nonHttpModern.length === 0) pass('radancy.parseModernResults() skips a non-http(s) posting link');
  else fail(`radancy.parseModernResults() should skip a javascript: link, got ${JSON.stringify(nonHttpModern.map((r) => r.url))}`);

  // ExampleCo list rows whose title is a class-named <span> inside the anchor
  // (not a heading) and whose location is a <span class="job-location">: the
  // old parser removed every span from the anchor, so it found no title.
  const LEGACY_SPAN_TITLE = `
<ul>
<li class="list__item"><div><button type="button" class="js-save-job-btn" data-job-id="501">Save</button></div>
<a class="list__item--content" href="/en/job/madrid/analyst-finance/1299/501" data-job-id="501">
<span class="jobtitle">Analyst, Finance &amp; Planning</span><br/><br/><span class="job-location"> Madrid, Spain </span><span class="button-circle"></span></a></li>
<li class="list__item"><a class="list__item--content" href="/en/job/multiple/buyer/1299/502" data-job-id="502">
<span class="jobtitle">Buyer</span><span class="job-location"> Multiple locations </span></a></li>
</ul>`;
  const spanRows = parseResults(LEGACY_SPAN_TITLE, 'https://careers.acme.example');
  if (spanRows.length === 2 && spanRows[0].title === 'Analyst, Finance & Planning' && spanRows[1].title === 'Buyer') pass('radancy.parseResults() reads a <span class="jobtitle"> title inside the anchor');
  else fail(`radancy.parseResults() span-title rows = ${JSON.stringify(spanRows)}`);
  if (spanRows[0]?.location === 'Madrid, Spain' && spanRows[1]?.location === 'Multiple locations') pass('radancy.parseResults() keeps the location the board prints, even a generic one');
  else fail(`radancy.parseResults() span-title locations = ${JSON.stringify(spanRows.map(r => r.location))}`);

  // ExampleCo modern rows: title in <h3 class="…__job-title"> and location in
  // <span class="… job-location"> INSIDE the link. The location must neither be
  // glued onto the title nor left empty.
  const MODERN_JOB_LOCATION = `
<ul>
<li class="search-results-list__item ">
<a class="search-results-list__job-link" href="/en/job/lyon/data-manager/3456/601" data-job-id="601">
<h3 class="search-results-list__job-title">Data Manager</h3>
<span class="search-results-list__job-info job-location">Lyon, Auvergne-Rh&ocirc;ne-Alpes, France</span></a>
<button type="button" class="search-results-list__save-job-btn js-save-job-btn" data-job-id="601"><span class="sr-only">Save</span></button></li>
<li class="search-results-list__item ">
<a class="search-results-list__job-link" href="/en/job/turin/buyer/3456/602" data-job-id="602">
<h3 class="search-results-list__job-title">Buyer</h3></a></li>
</ul>`;
  const mjRows = parseResults(MODERN_JOB_LOCATION, 'https://careers.acme.example');
  if (mjRows.length === 2 && mjRows[0].title === 'Data Manager' && mjRows[1].title === 'Buyer') pass('radancy.parseResults() keeps the location span out of a modern title');
  else fail(`radancy.parseResults() modern job-location titles = ${JSON.stringify(mjRows.map(r => r.title))}`);
  if (mjRows[0]?.location === 'Lyon, Auvergne-Rhône-Alpes, France' && mjRows[1]?.location === '') pass('radancy.parseResults() reads a modern row’s <span class="job-location"> and leaves a location-less row empty');
  else fail(`radancy.parseResults() modern job-location locations = ${JSON.stringify(mjRows.map(r => r.location))}`);

  // Review follow-up. A title element holding a nested element of its own type
  // is read whole, not cut at the inner closing tag.
  const NESTED_TITLE = `
<ul>
<li class="list__item"><a class="list__item--content" href="/en/job/madrid/lead/1299/701" data-job-id="701">
<div class="jobtitle">Lead <div class="tag">Hybrid</div> Analyst</div><span class="job-location">Madrid, Spain</span></a></li>
</ul>`;
  const nestedRows = parseResults(NESTED_TITLE, 'https://careers.acme.example');
  if (nestedRows.length === 1 && /^Lead\b.*Analyst$/.test(nestedRows[0].title) && nestedRows[0].location === 'Madrid, Spain') pass('radancy.parseResults() reads a title element that nests a same-type element in full');
  else fail(`radancy.parseResults() nested title rows = ${JSON.stringify(nestedRows)}`);

  // The last modern row has no location of its own and the page carries a
  // location-classed element after the list: the row must stay empty.
  const MODERN_TRAILING = `
<ul>
<li class="search-results-list__item ">
<a class="search-results-list__job-link" href="/en/job/turin/buyer/3456/801" data-job-id="801">
<h3 class="search-results-list__job-title">Buyer</h3></a></li>
</ul>
<div class="footer"><span class="job-location">Elsewhere, Nowhere</span></div>`;
  const trailRows = parseResults(MODERN_TRAILING, 'https://careers.acme.example');
  if (trailRows.length === 1 && trailRows[0].location === '') pass('radancy.parseResults() keeps the location fallback inside the last modern row');
  else fail(`radancy.parseResults() trailing location rows = ${JSON.stringify(trailRows)}`);

  // The title class is a whole class token: a `job-title-label` span is not the
  // title, so the anchor's own text stays the title.
  const LABEL_SPAN = '<a href="/job/madrid/buyer/1299/702" data-job-id="702">Buyer <span class="job-title-label">Job title</span></a>';
  const labelRows = parseLegacyResults(LABEL_SPAN, 'https://careers.acme.example');
  if (labelRows.length === 1 && labelRows[0].title === 'Buyer') pass('radancy.parseLegacyResults() matches the title class as a whole token, not a substring');
  else fail(`radancy.parseLegacyResults() label-span rows = ${JSON.stringify(labelRows)}`);


  // A <p class="job-location"> and a row with no location at all: the sibling
  // fallback must read the former and must not invent a location for the latter
  // (nor borrow the next row's).
  const LEGACY_MIXED = `
<ul>
<li><a href="/job/london/analyst/13015/1" data-job-id="1"><strong>Analyst</strong></a><p class="job-location">London (United Kingdom)</p></li>
<li><a href="/job/nowhere/unplaced/13015/2" data-job-id="2"><strong>Unplaced</strong></a></li>
<li><a href="/job/pune/engineer/13015/3" data-job-id="3"><strong>Engineer</strong></a><div class="job-location">Pune (India)</div></li>
</ul>`;
  const mixed = parseLegacyResults(LEGACY_MIXED, 'https://search.jobs.barclays').map(r => r.location);
  if (mixed.length === 3 && mixed[0] === 'London (United Kingdom)' && mixed[1] === '' && mixed[2] === 'Pune (India)') {
    pass('radancy.parseLegacyResults() reads a <p class="job-location"> and leaves a location-less row empty instead of borrowing the next row\u2019s');
  } else {
    fail(`radancy.parseLegacyResults() mixed locations = ${JSON.stringify(mixed)}`);
  }

  // careers.arm.com: a job-card row whose location is a sibling
  // <span class="location"> (a bare `location` class, no `job-location`), next to
  // a category span that must not be read. A class that only starts with
  // "location" (here a "location-label" with text) is not the location element.
  const LEGACY_ARM = `
<ul class="list-reset" id="search-results-jobs" data-results-count="426">
<li class="job-card fs-start fs-middle fs-container custom-row-gap-1">
  <a class="job-card__title fs-11 fs-m-11" href="/job/toronto/staff-security-architect/33099/91096676096" data-job-id="91096676096">Staff Security Architect</a>
  <span class="location">Toronto, Canada</span>
  <span class="category">Hardware Engineering</span>
  <button type="button" class="js-save-job-btn button" data-job-id="91096676096" data-org-id="33099"><span class="sr-only">Save job</span></button>
</li>
<li class="job-card fs-start fs-middle fs-container custom-row-gap-1">
  <a class="job-card__title fs-11 fs-m-11" href="/job/lund/graphics-engineer/33099/2" data-job-id="2">Graphics Engineer</a>
  <span class="location-label">Location</span>
  <span class="category">Software Engineering</span>
</li>
</ul>`;
  const armRows = parseLegacyResults(LEGACY_ARM, 'https://careers.arm.com');
  if (armRows.length === 2 && armRows[0].title === 'Staff Security Architect' && armRows[0].location === 'Toronto, Canada') {
    pass('radancy.parseLegacyResults() reads a sibling <span class="location"> (careers.arm.com)');
  } else {
    fail(`radancy.parseLegacyResults() Arm rows = ${JSON.stringify(armRows)}`);
  }
  if (armRows[1]?.location === '') pass('radancy.parseLegacyResults() does not take a "location-label" class for the location');
  else fail(`radancy.parseLegacyResults() Arm row 2 location = ${JSON.stringify(armRows[1]?.location)}`);

  // Legacy: Kaiser variant.
  const kpRows = parseLegacyResults(LEGACY_KP, 'https://www.kaiserpermanentejobs.org');
  if (kpRows.length === 1 && kpRows[0].title === 'Sales Representative II - Large Group' && kpRows[0].location === 'Denver, CO, Flexible, Full-time, Day') pass('radancy.parseLegacyResults() handles the Kaiser variant (no div / class / req span)');
  else fail(`radancy.parseLegacyResults() Kaiser = ${JSON.stringify(kpRows)}`);

  // parseResults must fall through to legacy only when modern finds nothing.
  if (parseResults(LEGACY_KP, 'https://www.kaiserpermanentejobs.org').length === 1) pass('radancy.parseResults() falls back to the legacy parser');
  else fail('radancy.parseResults() did not fall back to legacy markup');

  // Malformed rows degrade to nothing, never throw.
  const junkCases = [
    () => parseLegacyResults(null, 'https://x.example'),
    () => parseLegacyResults('<a data-job-id="1">no href</a>', 'https://x.example'),
    () => parseLegacyResults('<a href="/job/a/b/1/2">no data-job-id</a>', 'https://x.example'),
    () => parseLegacyResults('<a href="/not-a-job/x" data-job-id="1"><h2>T</h2></a>', 'https://x.example'),
    () => parseLegacyResults('<a href="/job/a/b/1/2" data-job-id="1"><h2></h2></a>', 'https://x.example'),
  ];
  let junkThrew = null;
  const junkCounts = [];
  for (const f of junkCases) {
    try { junkCounts.push(f().length); } catch (e2) { junkThrew = e2.message; break; }
  }
  if (!junkThrew && junkCounts.every((n) => n === 0)) pass('radancy.parseLegacyResults() rejects malformed rows without throwing');
  else fail(`radancy.parseLegacyResults() malformed: threw=${junkThrew} counts=${JSON.stringify(junkCounts)}`);

  if (parseLegacyResults(LEGACY_KP + LEGACY_KP, 'https://www.kaiserpermanentejobs.org').length === 1) pass('radancy.parseLegacyResults() dedupes a repeated data-job-id');
  else fail('radancy.parseLegacyResults() failed to dedupe repeated ids');

  // Fragment URL: the two params that decide whether this endpoint is usable.
  const fragUrl = new URL(buildFragmentUrl('https://careers.unitedhealthgroup.com/search-jobs', 3));
  if (fragUrl.pathname === '/search-jobs/results') pass('radancy.buildFragmentUrl() targets /search-jobs/results');
  else fail(`radancy.buildFragmentUrl() path = ${fragUrl.pathname}`);
  if (fragUrl.searchParams.get('SearchResultsModuleName') === 'Search Results') pass('radancy.buildFragmentUrl() sends SearchResultsModuleName (omitting it silently returns an empty result set)');
  else fail('radancy.buildFragmentUrl() must send SearchResultsModuleName');
  if (!fragUrl.searchParams.has('SearchFiltersModuleName')) pass('radancy.buildFragmentUrl() omits SearchFiltersModuleName (sending it re-attaches an ~8MB facet blob per page)');
  else fail('radancy.buildFragmentUrl() must NOT send SearchFiltersModuleName');
  if (fragUrl.searchParams.get('CurrentPage') === '3' && fragUrl.searchParams.get('RecordsPerPage') === '100') pass('radancy.buildFragmentUrl() sets CurrentPage and RecordsPerPage=100');
  else fail(`radancy.buildFragmentUrl() paging = ${fragUrl.searchParams.get('CurrentPage')}/${fragUrl.searchParams.get('RecordsPerPage')}`);

  // Totals drive pagination bounds.
  const totals = readFragmentTotals(LEGACY_UHG);
  if (totals.totalResults === 5889 && totals.totalPages === 59) pass('radancy.readFragmentTotals() reads data-total-results / data-total-pages');
  else fail(`radancy.readFragmentTotals() = ${JSON.stringify(totals)}`);
  if (readFragmentTotals('<div/>').totalPages === null && readFragmentTotals(null).totalResults === null) pass('radancy.readFragmentTotals() returns nulls for missing / non-string input');
  else fail('radancy.readFragmentTotals() should null out on bad input');

  // fetch(): fragment transport preferred, and it must NOT touch the heavy page.
  const fragCalls = [];
  const fragCtx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      fragCalls.push(url);
      return Number(new URL(url).searchParams.get('CurrentPage')) === 1
        ? { results: LEGACY_UHG, hasJobs: true }
        : { results: '', hasJobs: true };
    },
    fetchText: async () => { throw new Error('fetchText must not run when the fragment works'); },
  };
  const fragJobs = await radancy.fetch({ name: 'Optum', careers_url: 'https://careers.unitedhealthgroup.com/search-jobs' }, fragCtx);
  if (fragJobs.length === 2 && fragJobs[0].company === 'Optum' && fragJobs[0].title === 'Patient Service Representative') pass('radancy.fetch() uses the JSON fragment transport and stamps company');
  else fail(`radancy.fetch() fragment jobs = ${JSON.stringify(fragJobs)}`);
  if (fragCalls.length && fragCalls.every((u) => u.includes('/search-jobs/results'))) pass('radancy.fetch() never requests the heavy ?p=N page when the fragment works');
  else fail(`radancy.fetch() fragment calls = ${JSON.stringify(fragCalls)}`);

  // A ctx with no fetchJson at all (older callers) must still work via HTML.
  let noJsonCalls = 0;
  const noJsonCtx = { sleep: async () => {}, fetchText: async () => (noJsonCalls++ === 0 ? html : '<html></html>') };
  const noJsonJobs = await radancy.fetch({ name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' }, noJsonCtx);
  if (noJsonJobs.length === 2) pass('radancy.fetch() works when ctx has no fetchJson (HTML transport)');
  else fail(`radancy.fetch() without fetchJson returned ${noJsonJobs.length}`);

  // Fragment endpoint throwing → fall back to the HTML walk.
  let fbText = 0;
  const fbCtx = {
    sleep: async () => {},
    fetchJson: async () => { throw new Error('no fragment endpoint on this tenant'); },
    fetchText: async () => (fbText++ === 0 ? html : '<html></html>'),
  };
  const fbJobs = await radancy.fetch({ name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' }, fbCtx);
  if (fbJobs.length === 2 && fbText > 0) pass('radancy.fetch() falls back to ?p=N when the fragment endpoint throws');
  else fail(`radancy.fetch() fragment-throw fallback = ${fbJobs.length} jobs, ${fbText} text calls`);

  // Fragment returning unparseable HTML → also fall back (not a silent empty).
  let emptyText = 0;
  const emptyFragCtx = {
    sleep: async () => {},
    fetchJson: async () => ({ results: '<div>no rows here</div>', hasJobs: true }),
    fetchText: async () => (emptyText++ === 0 ? html : '<html></html>'),
  };
  const emptyFragJobs = await radancy.fetch({ name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' }, emptyFragCtx);
  if (emptyFragJobs.length === 2 && emptyText > 0) pass('radancy.fetch() falls back when the fragment parses to zero rows');
  else fail(`radancy.fetch() empty-fragment fallback = ${emptyFragJobs.length} jobs, ${emptyText} text calls`);

  // A resolved fragment request is proof of life even with zero rows: when the
  // HTML fallback then fails (e.g. 403 on ?p=1), fetch() must NOT throw
  // "unreachable" for a tenant it just talked to — it returns what it has.
  {
    let zeroErr = null;
    let zeroJobs = null;
    try {
      zeroJobs = await radancy.fetch(
        { name: 'Munich Re', api: 'https://careers.munichre.com/en/search-jobs' },
        {
          sleep: async () => {},
          fetchJson: async () => ({ results: '', hasJobs: false }),
          fetchText: async () => { throw new Error('403 on the HTML page'); },
        },
      );
    } catch (err) {
      zeroErr = err;
    }
    if (!zeroErr && Array.isArray(zeroJobs) && zeroJobs.length === 0) {
      pass('radancy.fetch() does not throw when the fragment resolved (zero rows) and the HTML fallback fails (fragment success = proof of life)');
    } else {
      fail(`radancy.fetch() fragment proof-of-life wrong: ${zeroErr ? `threw "${zeroErr.message}"` : JSON.stringify(zeroJobs)}`);
    }
  }

  // max_jobs bounds the fragment walk.
  const capCtx = { sleep: async () => {}, fetchJson: async () => ({ results: LEGACY_UHG, hasJobs: true }), fetchText: async () => { throw new Error('unused'); } };
  const cappedJobs = await radancy.fetch({ name: 'Optum', careers_url: 'https://careers.unitedhealthgroup.com/search-jobs', max_jobs: 1 }, capCtx);
  if (cappedJobs.length === 1 && cappedJobs.truncated?.reason === 'entry-limit') pass('radancy.fetch() honours max_jobs on the fragment transport as a reported entry-limit');
  else fail(`radancy.fetch() max_jobs=1 returned ${cappedJobs.length}`);

  // The truncation warning must report what was RETURNED, not the pre-slice
  // buffer. The page loop tests `jobs.length < maxJobs` before fetching, so a
  // final page can overshoot the cap — logging the buffer length would overstate
  // delivery in the one message whose entire job is accuracy about the shortfall.
  const rowFor = (id) => `<li><a href="/job/c/s/1/${id}" data-job-id="${id}"><h2>T${id}</h2><span class="job-location">X</span></a></li>`;
  let overshootPage = 0;
  const overshootWarnings = [];
  const realConsoleError = console.error;
  const overshootCtx = {
    sleep: async () => {},
    fetchJson: async () => {
      overshootPage++;
      const ids = [overshootPage * 10 + 1, overshootPage * 10 + 2, overshootPage * 10 + 3];
      return { results: `<section data-total-results="99" data-total-pages="9">${ids.map(rowFor).join('')}</section>`, hasJobs: true };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => overshootWarnings.push(String(m));
  let overshootJobs;
  try {
    // 3 rows/page with max_jobs 4 → page 2 pushes the buffer to 6, returns 4.
    overshootJobs = await radancy.fetch({ name: 'Overshoot', careers_url: 'https://x.example/search-jobs', max_jobs: 4 }, overshootCtx);
  } finally {
    console.error = realConsoleError;
  }
  const warned = (overshootWarnings.join(' ').match(/partly read \(entry-limit, (\d+) read\)/) || [])[1];
  if (overshootJobs.length === 4 && warned === '4') {
    pass('radancy truncation warning reports the returned count, not the pre-slice buffer');
  } else {
    fail(`radancy truncation warning: returned ${overshootJobs?.length}, warned "${warned}" (expected 4 / "4")`);
  }
  if (overshootJobs.truncated?.reason === 'entry-limit' && overshootJobs.truncated.fetched === 4) pass('radancy.fetch() marks the board partial when max_jobs cuts the fragment walk');
  else fail(`radancy.fetch() max_jobs cut: truncated = ${JSON.stringify(overshootJobs.truncated)}`);

  // ══════════════════════════════════════════════════════════════════════════
  // ctx.maxPages / verify-portals probe handling (ADDING_A_PROVIDER.md's
  // ctx.maxPages convention — SHOULD cap the walk, MUST propagate a
  // ctx.fetch* rejection unwrapped instead of swallowing it)
  // ══════════════════════════════════════════════════════════════════════════

  // A non-string json.results on page 2+ must throw descriptively, not be
  // silently coerced to [] and read as a natural end — a real "no more jobs"
  // page is still a STRING (confirmed live: it can parse to zero rows
  // without being empty), so anything else is a malformed response.
  const malformedWarnings = [];
  const malformedCtx = {
    sleep: async () => {},
    fetchJson: async (u) => {
      const page = Number(new URL(u).searchParams.get('CurrentPage'));
      if (page === 2) return { results: { unexpected: 'shape' }, hasJobs: true };
      return {
        results: `<section data-total-results="500" data-total-pages="5">${rowFor(page * 10 + 1)}</section>`,
        hasJobs: true,
      };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => malformedWarnings.push(String(m));
  let malformedJobs;
  try {
    malformedJobs = await radancy.fetch({ name: 'MalformedResults', careers_url: 'https://t.example/search-jobs' }, malformedCtx);
  } finally {
    console.error = realConsoleError;
  }
  if (malformedJobs.length === 1 && malformedWarnings.some((m) => m.includes('unexpected fragment response shape'))) {
    pass('radancy.fetch() throws on a non-string json.results instead of reading it as a natural end');
  } else {
    fail(`radancy.fetch() malformed-results handling: jobs=${malformedJobs?.length} warnings=${JSON.stringify(malformedWarnings)}`);
  }

  // ctx.maxPages caps the walk (SHOULD) — a source claiming far more pages
  // than the probe budget must not be walked past that budget, and no
  // "raise max_pages" advice fires for a limit that was the probe's own,
  // not the tenant's real config.
  let probeCapPage = 0;
  const probeCapWarnings = [];
  const probeCapCtx = {
    maxPages: 1,
    sleep: async () => {},
    fetchJson: async () => {
      probeCapPage++;
      return {
        results: `<section data-total-results="500" data-total-pages="5">${rowFor(probeCapPage * 10 + 1)}</section>`,
        hasJobs: true,
      };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => probeCapWarnings.push(String(m));
  let probeCapJobs;
  try {
    probeCapJobs = await radancy.fetch({ name: 'ProbeCapped', careers_url: 'https://s.example/search-jobs' }, probeCapCtx);
  } finally {
    console.error = realConsoleError;
  }
  if (probeCapJobs.length === 1 && probeCapPage === 1 && probeCapWarnings.length === 0) {
    pass('radancy.fetch() caps the walk to ctx.maxPages while probing, with no cap warning');
  } else {
    fail(`radancy.fetch() probe-cap handling: jobs=${probeCapJobs?.length} pages=${probeCapPage} warnings=${JSON.stringify(probeCapWarnings)}`);
  }

  // A ctx.fetch* rejection while probing — the shape of verify-portals.mjs's
  // budget-exhaustion sentinel — must propagate unwrapped, not be absorbed
  // into a normal stopReason/partial-result path: a swallowed sentinel reads
  // to verify-portals as "board is down" instead of "live, partial".
  class FakeProbeBudgetReached extends Error {}
  const probeErrorCtx = {
    maxPages: 3,
    sleep: async () => {},
    fetchJson: async (u) => {
      const page = Number(new URL(u).searchParams.get('CurrentPage'));
      if (page === 2) throw new FakeProbeBudgetReached('budget exhausted');
      return {
        results: `<section data-total-results="500" data-total-pages="5">${rowFor(page * 10 + 1)}</section>`,
        hasJobs: true,
      };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  let probeErrorCaught = null;
  try {
    await radancy.fetch({ name: 'ProbeError', careers_url: 'https://r.example/search-jobs' }, probeErrorCtx);
  } catch (err) {
    probeErrorCaught = err;
  }
  if (probeErrorCaught instanceof FakeProbeBudgetReached) {
    pass('radancy.fetch() propagates a ctx.fetch* rejection unwrapped while probing (JSON transport)');
  } else {
    fail(`radancy.fetch() probe-error propagation (JSON): ${probeErrorCaught?.constructor?.name || probeErrorCaught}`);
  }

  // Same propagation requirement on the HTML fallback transport.
  const probeErrorHtmlCtx = {
    maxPages: 3,
    sleep: async () => {},
    fetchText: async (u) => {
      const p = Number(new URL(u).searchParams.get('p'));
      if (p === 2) throw new FakeProbeBudgetReached('budget exhausted');
      return html; // page 1: 2 jobs, proves succeededOnce would otherwise apply
    },
  };
  let probeErrorHtmlCaught = null;
  try {
    await radancy.fetch({ name: 'ProbeErrorHtml', api: 'https://qh.example/search-jobs' }, probeErrorHtmlCtx);
  } catch (err) {
    probeErrorHtmlCaught = err;
  }
  if (probeErrorHtmlCaught instanceof FakeProbeBudgetReached) {
    pass('radancy.fetch() propagates a ctx.fetch* rejection unwrapped while probing (HTML transport)');
  } else {
    fail(`radancy.fetch() probe-error propagation (HTML): ${probeErrorHtmlCaught?.constructor?.name || probeErrorHtmlCaught}`);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // Cache-buster + total-mismatch handling (added after a live investigation
  // of 11 TalentBrew tenants — see the transport note at the top of the file)
  // ══════════════════════════════════════════════════════════════════════════

  // A board that ends before max_jobs is whole: no warning, no mark. (A board
  // that exactly fills max_jobs cannot be told from a bigger one without one
  // more request, so it is reported entry-limit; the user asked for a sample.)
  const exactWarnings = [];
  const exactCtx = {
    sleep: async () => {},
    fetchJson: async () => ({
      results: `<section data-total-results="3" data-total-pages="1">${rowFor(1)}${rowFor(2)}${rowFor(3)}</section>`,
      hasJobs: true,
    }),
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => exactWarnings.push(String(m));
  let exactJobs;
  try {
    exactJobs = await radancy.fetch({ name: 'ExactFit', careers_url: 'https://u.example/search-jobs', max_jobs: 5 }, exactCtx);
  } finally {
    console.error = realConsoleError;
  }
  if (exactJobs.length === 3 && exactWarnings.length === 0 && exactJobs.truncated === undefined) {
    pass('radancy.fetch() leaves a board that ends before max_jobs unmarked and silent');
  } else {
    fail(`radancy.fetch() board under max_jobs: jobs=${exactJobs?.length} truncated=${JSON.stringify(exactJobs?.truncated)} warnings=${JSON.stringify(exactWarnings)}`);
  }

  // Every fetch call — both JSON fragment pages and the HTML fallback — must
  // refuse a redirect (#1440's mandatory SSRF guard, every peer provider
  // sets it; flagged as a pre-existing gap on radancy.mjs specifically in
  // review). A 3xx is still blocked at DNS resolution by the central
  // _ip-guard.mjs, so this is defense-in-depth, not a live bypass — but the
  // convention is per-provider, so it belongs here too.
  const redirectCallsJson = [];
  const redirectJsonCtx = {
    sleep: async () => {},
    fetchJson: async (u, o) => {
      redirectCallsJson.push(o?.redirect);
      const page = Number(new URL(u).searchParams.get('CurrentPage'));
      return page === 1
        ? { results: `<section data-total-results="4" data-total-pages="2">${rowFor(1)}${rowFor(2)}</section>`, hasJobs: true }
        : { results: `<section data-total-results="4" data-total-pages="2">${rowFor(3)}</section>`, hasJobs: true };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  await radancy.fetch({ name: 'RedirectCheckJson', careers_url: 'https://redirect-json.example/search-jobs' }, redirectJsonCtx);
  if (redirectCallsJson.length >= 2 && redirectCallsJson.every((r) => r === 'error')) {
    pass('radancy.fetch() sets redirect:"error" on every JSON fragment request');
  } else {
    fail(`radancy.fetch() JSON redirect option: ${JSON.stringify(redirectCallsJson)}`);
  }

  const redirectCallsHtml = [];
  const redirectHtmlCtx = {
    sleep: async () => {},
    fetchText: async (u, o) => {
      redirectCallsHtml.push(o?.redirect);
      return redirectCallsHtml.length === 1 ? html : '<html></html>';
    },
  };
  await radancy.fetch({ name: 'RedirectCheckHtml', careers_url: 'https://redirect-html.example/search-jobs' }, redirectHtmlCtx);
  if (redirectCallsHtml.length >= 2 && redirectCallsHtml.every((r) => r === 'error')) {
    pass('radancy.fetch() sets redirect:"error" on every HTML ?p=N request');
  } else {
    fail(`radancy.fetch() HTML redirect option: ${JSON.stringify(redirectCallsHtml)}`);
  }

  // No resolveMaxJobs: there is no default or clamped job cap to resolve.
  if (radancyModule.resolveMaxJobs === undefined) pass('radancy exports no job-cap resolver (no silent default cap)');
  else fail('radancy still exports resolveMaxJobs');

  // The cache-buster must vary per call — a caching layer keying on the URL
  // still produces a stable, wrong result if the extra parameter is itself
  // deterministic (e.g. derived from `page`, which repeats across fetch()
  // calls for the same page number).
  const cbUrl1 = new URL(buildFragmentUrl('https://x.example/search-jobs', 1));
  const cbUrl2 = new URL(buildFragmentUrl('https://x.example/search-jobs', 1));
  if (cbUrl1.searchParams.get('_') && cbUrl1.searchParams.get('_') !== cbUrl2.searchParams.get('_')) {
    pass('radancy.buildFragmentUrl() appends a per-call random cache-buster');
  } else {
    fail(`radancy.buildFragmentUrl() cache-buster missing or not unique: ${cbUrl1.searchParams.get('_')} / ${cbUrl2.searchParams.get('_')}`);
  }

  // A source total overstating what pagination actually serves is routine
  // (verified live on 4 of 9 tenants) and must never fire the "raise
  // max_pages" warning — that advice cannot fix a source-side count, and
  // firing it here would be noise on a majority of real tenants.
  const overstateWarnings = [];
  const overstateCtx = {
    sleep: async () => {},
    fetchJson: async () => ({
      results: `<section data-total-results="10" data-total-pages="1">${rowFor('501')}</section>`,
      hasJobs: true,
    }),
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => overstateWarnings.push(String(m));
  let overstateJobs;
  try {
    overstateJobs = await radancy.fetch({ name: 'Understated', careers_url: 'https://y.example/search-jobs' }, overstateCtx);
  } finally {
    console.error = realConsoleError;
  }
  if (overstateJobs.length === 1 && overstateWarnings.length === 0) {
    pass('radancy.fetch() does not warn when a natural page-1 end falls short of an inflated totalResults');
  } else {
    fail(`radancy.fetch() overstated-total handling: ${overstateJobs?.length} jobs, warnings=${JSON.stringify(overstateWarnings)}`);
  }
  if (overstateJobs.truncated === undefined) pass('radancy.fetch() leaves a natural end under an inflated total unmarked');
  else fail(`radancy.fetch() natural end was marked: ${JSON.stringify(overstateJobs.truncated)}`);

  // max_pages capping the walk short of the source's own LARGER totalPages IS
  // worth a warning — this is the one case where "raise max_pages" is
  // actually actionable.
  let capPage = 0;
  const capWarnings = [];
  const genuineCapCtx = {
    sleep: async () => {},
    fetchJson: async () => {
      capPage++;
      return {
        // Full pages: a short page is the board's end and takes precedence over a cap.
        results: `<section data-total-results="500" data-total-pages="5">${Array.from({ length: 100 }, (_, i) => rowFor(capPage * 1000 + i)).join('')}</section>`,
        hasJobs: true,
      };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => capWarnings.push(String(m));
  let genuineCapJobs;
  try {
    genuineCapJobs = await radancy.fetch({ name: 'CappedShort', careers_url: 'https://z.example/search-jobs', max_pages: 2 }, genuineCapCtx);
  } finally {
    console.error = realConsoleError;
  }
  const genuineCapWarned = capWarnings.some((m) => /partly read \(entry-limit/.test(m));
  if (genuineCapJobs.length === 200 && capPage === 2 && genuineCapWarned) {
    pass('radancy.fetch() warns when entry max_pages stops the fragment walk with pages left');
  } else {
    fail(`radancy.fetch() genuine cap handling: jobs=${genuineCapJobs?.length} pages=${capPage} warned=${genuineCapWarned}`);
  }
  if (genuineCapJobs.truncated?.reason === 'entry-limit' && genuineCapJobs.truncated.fetched === 200) pass('radancy.fetch() marks the board partial when max_pages cuts the fragment walk');
  else fail(`radancy.fetch() max_pages cut: truncated = ${JSON.stringify(genuineCapJobs.truncated)}`);

  // A fragment page shorter than page 1 is the board's end, with no
  // data-total-pages to say so and before the entry's max_pages: no warning, no mark.
  const shortFragmentWarnings = [];
  const shortCalls = [];
  console.error = (m) => shortFragmentWarnings.push(String(m));
  let shortFragment;
  try {
    shortFragment = await radancy.fetch({ name: 'ShortFragment', careers_url: 'https://s.example/search-jobs', max_pages: 5 }, {
      sleep: async () => {},
      fetchJson: async (u) => {
        const page = Number(new URL(u).searchParams.get('CurrentPage'));
        shortCalls.push(page);
        const n = page === 1 ? 100 : page === 2 ? 30 : 100;
        return { results: `<section>${Array.from({ length: n }, (_, i) => rowFor(page * 1000 + i)).join('')}</section>`, hasJobs: true };
      },
      fetchText: async () => { throw new Error('unused'); },
    });
  } finally {
    console.error = realConsoleError;
  }
  if (shortFragment.length === 130 && shortCalls.join(',') === '1,2' && shortFragment.truncated === undefined && shortFragmentWarnings.length === 0) {
    pass('radancy.fetch() treats a fragment page shorter than page 1 as the end of the board');
  } else {
    fail(`radancy.fetch() short fragment page: ${shortFragment.length} jobs, pages ${shortCalls}, truncated = ${JSON.stringify(shortFragment.truncated)}, warnings ${JSON.stringify(shortFragmentWarnings)}`);
  }

  // (a) 25,050 postings on the fragment transport: 251 pages of 100, past the old
  // 200-page cap and 12x the old silent 2,000-posting default, read whole.
  // data-total-pages is overstated (500) and does not keep the walk going.
  const bigCalls = [];
  const bigWarnings = [];
  console.error = (m) => bigWarnings.push(String(m));
  let bigFrag;
  try {
    bigFrag = await radancy.fetch({ name: 'BigFragment', careers_url: 'https://big.example/search-jobs' }, {
      sleep: async () => {},
      fetchJson: async (u) => {
        const page = Number(new URL(u).searchParams.get('CurrentPage'));
        bigCalls.push(page);
        const start = (page - 1) * 100;
        const n = Math.max(0, Math.min(100, 25050 - start));
        return { results: `<section data-total-results="50000" data-total-pages="500">${Array.from({ length: n }, (_, i) => rowFor(start + i)).join('')}</section>`, hasJobs: true };
      },
      fetchText: async () => { throw new Error('unused'); },
    });
  } finally {
    console.error = realConsoleError;
  }
  if (bigFrag.length === 25050 && bigCalls.length === 251 && !boardTruncation(bigFrag) && bigWarnings.length === 0) {
    pass('radancy.fetch() reads a 25,050-posting fragment board whole (251 requests, not reported partial)');
  } else {
    fail(`radancy.fetch() big fragment board: ${bigFrag.length} jobs, ${bigCalls.length} requests, truncated = ${JSON.stringify(boardTruncation(bigFrag))}, warnings ${JSON.stringify(bigWarnings.slice(0, 3))}`);
  }

  // A mid-walk JSON fetch error must keep earlier pages and log why
  // pagination stopped, distinct from — and without — cap advice. Page 2
  // fails on EVERY attempt (retries included, via fetchJsonWithRetry) — a
  // one-shot-then-recovers mock would silently "fix itself" on retry and
  // prove nothing about the error path.
  const errWarnings = [];
  const jsonErrorCtx = {
    sleep: async () => {},
    fetchJson: async (u) => {
      const page = Number(new URL(u).searchParams.get('CurrentPage'));
      if (page === 2) {
        const err = new Error('503 on page 2');
        err.status = 503;
        throw err;
      }
      return {
        results: `<section data-total-results="500" data-total-pages="5">${rowFor(page * 10 + 1)}</section>`,
        hasJobs: true,
      };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => errWarnings.push(String(m));
  let jsonErrorJobs;
  try {
    jsonErrorJobs = await radancy.fetch({ name: 'MidWalkError', careers_url: 'https://w.example/search-jobs' }, jsonErrorCtx);
  } finally {
    console.error = realConsoleError;
  }
  const errLogged = errWarnings.some((m) => m.includes('503 on page 2'));
  const noCapAdvice = !errWarnings.some((m) => /raise max_jobs\/max_pages/.test(m));
  if (jsonErrorJobs.length === 1 && errLogged && noCapAdvice) {
    pass('radancy.fetch() keeps earlier pages and logs the fetch error on a mid-walk JSON failure, without cap advice');
  } else {
    fail(`radancy.fetch() mid-walk JSON error handling: jobs=${jsonErrorJobs?.length} warnings=${JSON.stringify(errWarnings)}`);
  }
  if (jsonErrorJobs.truncated?.reason === 'fetch-error' && jsonErrorJobs.truncated.fetched === 1) pass('radancy.fetch() marks the board partial when a later fragment page fails');
  else fail(`radancy.fetch() later fragment page failure: truncated = ${JSON.stringify(jsonErrorJobs.truncated)}`);

  // The actual point of routing through fetchJsonWithRetry: a page that
  // fails once transiently (429/5xx/network) then succeeds must recover
  // silently — no lost page, no error logged — where the old bare
  // ctx.fetchJson call would have permanently truncated the walk from
  // there on a single blip.
  let attemptsOnPage2 = 0;
  const transientWarnings = [];
  const transientCtx = {
    sleep: async () => {},
    fetchJson: async (u) => {
      const page = Number(new URL(u).searchParams.get('CurrentPage'));
      if (page === 2) {
        attemptsOnPage2++;
        if (attemptsOnPage2 === 1) {
          const err = new Error('503 Service Unavailable');
          err.status = 503;
          throw err;
        }
      }
      return {
        results: `<section data-total-results="500" data-total-pages="3">${page <= 3 ? rowFor(page * 10 + 1) : ''}</section>`,
        hasJobs: true,
      };
    },
    fetchText: async () => { throw new Error('unused'); },
  };
  console.error = (m) => transientWarnings.push(String(m));
  let transientJobs;
  try {
    transientJobs = await radancy.fetch({ name: 'TransientBlip', careers_url: 'https://v.example/search-jobs' }, transientCtx);
  } finally {
    console.error = realConsoleError;
  }
  if (transientJobs.length === 3 && attemptsOnPage2 === 2 && transientWarnings.length === 0) {
    pass('radancy.fetch() recovers a page that fails once transiently, via fetchJsonWithRetry, with no data lost and no warning');
  } else {
    fail(`radancy.fetch() transient-recovery handling: jobs=${transientJobs?.length} attempts=${attemptsOnPage2} warnings=${JSON.stringify(transientWarnings)}`);
  }
} catch (e) {
  fail(`radancy provider tests crashed: ${e.message}`);
}
