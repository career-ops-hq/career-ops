// tests/providers/rheinmetall.test.mjs — moved verbatim from test-all.mjs (#1549).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — rheinmetall (SSR vacancy-list parser)');
try {
  const rheinmetallModule = await import(pathToFileURL(join(ROOT, 'providers/rheinmetall.mjs')).href);
  const rheinmetall = rheinmetallModule.default;
  const { resolveListUrl, parseVacancies } = rheinmetallModule;

  if (rheinmetall.id === 'rheinmetall') pass('rheinmetall.id is "rheinmetall"');
  else fail(`rheinmetall.id is ${JSON.stringify(rheinmetall.id)}`);

  // resolveListUrl — keeps an explicit vacancies URL, defaults everything else
  // on the rheinmetall.com host to /en, rejects foreign hosts.
  if (resolveListUrl({ api: 'https://www.rheinmetall.com/de/career/vacancies' }) === 'https://www.rheinmetall.com/de/career/vacancies') pass('rheinmetall.resolveListUrl() keeps an explicit locale list URL');
  else fail('rheinmetall.resolveListUrl() should keep /de/career/vacancies');
  if (resolveListUrl({ careers_url: 'https://www.rheinmetall.com/en/career' }) === 'https://www.rheinmetall.com/en/career/vacancies') pass('rheinmetall.resolveListUrl() defaults non-list URLs to /en/career/vacancies');
  else fail('rheinmetall.resolveListUrl() should default to the EN list');
  // The apex 301s to www; with redirect:'error' as the transport default it has to be pinned, not followed.
  if (resolveListUrl({ api: 'https://rheinmetall.com/en/career/vacancies' }) === 'https://www.rheinmetall.com/en/career/vacancies') pass('rheinmetall.resolveListUrl() pins the apex host to www');
  else fail(`rheinmetall.resolveListUrl() should pin the apex to www: ${resolveListUrl({ api: 'https://rheinmetall.com/en/career/vacancies' })}`);
  if (resolveListUrl({ api: 'http://rheinmetall.com/en/career/vacancies' }) === 'https://www.rheinmetall.com/en/career/vacancies') pass('rheinmetall.resolveListUrl() upgrades http to https');
  else fail(`rheinmetall.resolveListUrl() should upgrade http to https: ${resolveListUrl({ api: 'http://rheinmetall.com/en/career/vacancies' })}`);
  if (resolveListUrl({ api: 'ftp://www.rheinmetall.com/en/career/vacancies' }) === null) pass('rheinmetall.resolveListUrl() rejects non-http schemes');
  else fail('rheinmetall.resolveListUrl() should reject non-http schemes');
  if (resolveListUrl({ careers_url: 'https://evil.com/x.rheinmetall.com' }) === null) pass('rheinmetall.resolveListUrl() rejects path-spoofed host');
  else fail('rheinmetall.resolveListUrl() should reject path-spoofed host');
  if (rheinmetall.detect({ careers_url: 'https://rheinmetall.com.evil.com/en/career/vacancies' }) === null) pass('rheinmetall.detect() rejects suffix-spoofed host');
  else fail('rheinmetall.detect() should reject suffix-spoofed host');

  // parseVacancies — the tricky part is that ONE card holds THREE anchors to
  // the same job; a cross-card regex would pair card A's trailing anchor with
  // card B's title. Fixture mirrors the live markup shape.
  const card = (id, title, org) =>
    '<div class="flex gap-0.5 group">' +
    `<a href="/en/job/slug_${id}/${id}" target="_blank">img</a>` +
    `<div><a href="/en/job/slug_${id}/${id}"><div class="text-sm font-bold md:text-xl mb-2">${title}</div></a>` +
    `<div class="flex flex-wrap mr-6"> ${org} </div></div>` +
    `<a href="/en/job/slug_${id}/${id}">arrow</a>` +
    '</div>';
  const pageHtml = '<html>' + card('111', 'Fertigungssteuerer (m/w/d)', 'Rheinmetall Landsysteme GmbH | Kassel') + card('222', 'Softwareentwickler &amp; Architekt', 'Rheinmetall Air Defence AG | Z&#252;rich') + '</html>';
  const rows = parseVacancies(pageHtml, 'https://www.rheinmetall.com');
  if (rows.length === 2) pass('rheinmetall.parseVacancies() yields one row per card (3 anchors collapse)');
  else fail(`rheinmetall.parseVacancies() returned ${rows.length}, expected 2`);
  if (rows[0]?.title === 'Fertigungssteuerer (m/w/d)' && rows[1]?.title === 'Softwareentwickler & Architekt') pass('rheinmetall.parseVacancies() pairs each id with ITS OWN title (no cross-card bleed)');
  else fail(`rheinmetall.parseVacancies() titles wrong: ${JSON.stringify(rows.map((r) => r.title))}`);
  if (rows[0]?.location === 'Kassel' && rows[1]?.location === 'Zürich') pass('rheinmetall.parseVacancies() extracts the city from "Company | City" (entities decoded)');
  else fail(`rheinmetall.parseVacancies() locations wrong: ${JSON.stringify(rows.map((r) => r.location))}`);
  if (rows[0]?.url === 'https://www.rheinmetall.com/en/job/slug_111/111') pass('rheinmetall.parseVacancies() builds absolute job URLs');
  else fail(`rheinmetall.parseVacancies() url wrong: ${JSON.stringify(rows[0]?.url)}`);
  if (parseVacancies('<html>no cards</html>', 'https://x').length === 0 && parseVacancies(undefined, 'https://x').length === 0) pass('rheinmetall.parseVacancies() returns [] for card-less / non-string input');
  else fail('rheinmetall.parseVacancies() should return [] without cards');

  // fetch — paginates ?page=N, stops when a page brings no fresh ids (the
  // server clamps past-the-end pages to the last page).
  const rhmPages = [pageHtml, '<html>' + card('333', 'C', 'X GmbH | Kiel') + '</html>', '<html>' + card('333', 'C', 'X GmbH | Kiel') + '</html>'];
  let rhmCalls = 0;
  const rhmSeen = [];
  const rhmCtx = { sleep: async () => {}, fetchText: async (url) => { rhmSeen.push(url); return rhmPages[rhmCalls++] ?? rhmPages[2]; } };
  const rhmJobs = await rheinmetall.fetch({ name: 'Rheinmetall', api: 'https://www.rheinmetall.com/en/career/vacancies' }, rhmCtx);
  if (rhmJobs.length === 3 && rhmCalls === 3) pass('rheinmetall.fetch() paginates and stops on a clamped (no-fresh-ids) page');
  else fail(`rheinmetall.fetch() returned ${rhmJobs.length} jobs after ${rhmCalls} calls`);
  if (rhmSeen[0]?.endsWith('?page=1') && rhmSeen[1]?.endsWith('?page=2')) pass('rheinmetall.fetch() pages via ?page=N (1-based)');
  else fail(`rheinmetall.fetch() paged wrong: ${JSON.stringify(rhmSeen)}`);

  // Pagination ends only on proof of the list's end (providers/_paginate.mjs).
  // The old code stopped silently at MAX_PAGES = 150 pages / MAX_JOBS = 1,500.
  {
    const warns = [];
    const origErr = console.error;
    console.error = (...a) => warns.push(a.join(' '));
    // TOTAL postings, 10 per page; past the end either empty or clamped to the last page.
    const board = (TOTAL, calls, { clamp = false } = {}) => ({
      sleep: async () => {},
      fetchText: async (url) => {
        calls.n++;
        let p = Number(new URL(url).searchParams.get('page'));
        const last = Math.ceil(TOTAL / 10);
        if (p > last) { if (!clamp) return '<html></html>'; p = last; }
        let html = '<html>';
        for (let i = (p - 1) * 10; i < Math.min(p * 10, TOTAL); i++) html += card(String(100000 + i), `Role ${i}`, 'Rheinmetall AG | Kassel');
        return html + '</html>';
      },
    });
    const e = (extra = {}) => ({ name: 'Rheinmetall', api: 'https://www.rheinmetall.com/en/career/vacancies', ...extra });
    try {
      let calls = { n: 0 };
      let jobs = await rheinmetall.fetch(e(), board(5000, calls));
      if (jobs.length === 5000 && new Set(jobs.map((j) => j.url)).size === 5000 && calls.n === 501 && warns.length === 0 && !boardTruncation(jobs) && !('id' in jobs[0])) pass('rheinmetall reads a 5,000-posting list whole (old caps: 150 pages / 1,500 jobs), ending on the empty page');
      else fail(`rheinmetall big list wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);

      warns.length = 0; calls = { n: 0 };
      jobs = await rheinmetall.fetch(e(), board(4995, calls, { clamp: true }));
      if (jobs.length === 4995 && calls.n === 501 && !boardTruncation(jobs)) pass('rheinmetall ends on a clamped past-the-end page of already-seen ids');
      else fail(`rheinmetall clamp wrong: ${jobs.length} jobs, ${calls.n} calls`);

      warns.length = 0; calls = { n: 0 };
      jobs = await rheinmetall.fetch(e(), { ...board(5000, calls), maxPages: 1 });
      if (jobs.length === 10 && calls.n === 1 && warns.length === 0 && !boardTruncation(jobs)) pass('rheinmetall health probe (ctx.maxPages: 1) reads one page, silently');
      else fail(`rheinmetall probe wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);

      warns.length = 0; calls = { n: 0 };
      jobs = await rheinmetall.fetch(e({ max_pages: 3 }), board(5000, calls));
      const t = boardTruncation(jobs);
      if (jobs.length === 30 && calls.n === 3 && t?.reason === 'entry-limit' && warns.length === 1 && /Rheinmetall partly read \(entry-limit/.test(warns[0])) pass('rheinmetall entry max_pages is a reported partial read (entry-limit)');
      else fail(`rheinmetall entry limit wrong: ${jobs.length} jobs, ${calls.n} calls, t=${JSON.stringify(t)}, warns=${JSON.stringify(warns)}`);

      // A transient 503 on a later page is retried (providers/_paginate.mjs
      // retries every page request), not turned into a lost or partial board.
      warns.length = 0; calls = { n: 0 };
      const flaky = board(50, calls);
      let failedOnce = false;
      const fetchFlaky = flaky.fetchText;
      flaky.fetchText = async (url) => {
        if (!failedOnce && url.endsWith('?page=3')) { failedOnce = true; calls.n++; throw Object.assign(new Error('HTTP 503'), { status: 503 }); }
        return fetchFlaky(url);
      };
      jobs = await rheinmetall.fetch(e(), flaky);
      if (jobs.length === 50 && failedOnce && !boardTruncation(jobs) && warns.length === 0) pass('rheinmetall retries a transient later-page 503 and reads the list whole');
      else fail(`rheinmetall transient retry wrong: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, warns=${JSON.stringify(warns)}`);

      // A later page that keeps failing keeps what was read, reported partial.
      warns.length = 0; calls = { n: 0 };
      const broken = board(50, calls);
      const fetchBroken = broken.fetchText;
      broken.fetchText = async (url) => {
        if (url.endsWith('?page=3')) throw Object.assign(new Error('HTTP 503'), { status: 503 });
        return fetchBroken(url);
      };
      jobs = await rheinmetall.fetch(e(), broken);
      if (jobs.length === 20 && boardTruncation(jobs)?.reason === 'fetch-error' && warns.length === 1) pass('rheinmetall keeps the pages read before a failing later page, reported partial (fetch-error)');
      else fail(`rheinmetall later-page failure wrong: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}`);

      // A page of cards the parser drops (no job link) is still progress: the
      // walk goes on to the next page instead of ending as a repeated page.
      warns.length = 0; calls = { n: 0 };
      const dropped = board(30, calls);
      const fetchDropped = dropped.fetchText;
      dropped.fetchText = async (url) => {
        if (url.endsWith('?page=2')) { calls.n++; return '<html>' + Array.from({ length: 10 }, (_, i) => `<div class="flex gap-0.5 group"><div>no link ${i}</div></div>`).join('') + '</html>'; }
        return fetchDropped(url);
      };
      jobs = await rheinmetall.fetch(e(), dropped);
      if (jobs.length === 20 && !boardTruncation(jobs)) pass('rheinmetall walks past a page of link-less cards (progress is judged on raw cards)');
      else fail(`rheinmetall link-less page wrong: ${jobs.length} jobs`);
    } finally {
      console.error = origErr;
    }
  }

  // Regression (#1639 lineage) — a numeric entity above U+10FFFF must not throw
  // RangeError out of the whole parse. The local decodeEntities copy guarded
  // only with Number.isFinite (no `<= 0x10FFFF` / surrogate check), so ONE
  // adversarial/malformed entity (&#99999999;, &#xFFFFFFFF;) crashed the entire
  // provider parse and scan.mjs's per-company catch dropped EVERY posting for
  // that run. parseVacancies now routes through the shared guarded decoder, which
  // degrades an out-of-range or lone-surrogate entity to literal text while
  // still decoding valid ones (&amp;).
  {
    const badPage = '<html>' + card('9001', 'Overflow &#99999999; &amp; Hex &#xFFFFFFFF; Surrogate &#xD800;', 'Rheinmetall AG | Kassel') + '</html>';
    let badRows, badThrew = null;
    try { badRows = parseVacancies(badPage, 'https://www.rheinmetall.com'); } catch (e) { badThrew = e; }
    if (badThrew) fail(`rheinmetall.parseVacancies() threw ${badThrew.name} on an out-of-range numeric entity (unguarded String.fromCodePoint): ${badThrew.message}`);
    else if (badRows.length === 1 && badRows[0].title === 'Overflow &#99999999; & Hex &#xFFFFFFFF; Surrogate &#xD800;') pass('rheinmetall.parseVacancies() tolerates out-of-range / surrogate entities, degrading them to literal text while still decoding &amp; (no RangeError crash)');
    else fail(`rheinmetall.parseVacancies() out-of-range entity wrong: ${JSON.stringify(badRows)}`);
  }

  // Slug-fallback branch — when the md:text-xl headline div is absent (a markup
  // shift), the title is rebuilt from the URL slug via decodeURIComponent, which
  // throws URIError on a malformed percent-sequence. A bad scraped href must
  // degrade to its raw slug, not abort the whole page's parse.
  {
    const noHeadlineCard = (id, slug, org) =>
      '<div class="flex gap-0.5 group">' +
      `<a href="/en/job/${slug}/${id}" target="_blank">img</a>` +
      `<div><a href="/en/job/${slug}/${id}">link</a>` +
      `<div class="flex flex-wrap mr-6"> ${org} </div></div>` +
      '</div>';
    const fallbackPage = '<html>'
      + noHeadlineCard('9100', 'Bad%ZZ_Slug', 'Rheinmetall AG | Kassel')
      + noHeadlineCard('9101', 'Data_Engineer_Bremen', 'Rheinmetall AG | Bremen')
      + '</html>';
    let fbRows, fbThrew = null;
    try { fbRows = parseVacancies(fallbackPage, 'https://www.rheinmetall.com'); } catch (e) { fbThrew = e; }
    if (fbThrew) fail(`rheinmetall.parseVacancies() threw ${fbThrew.name} on a malformed percent-sequence in a scraped slug: ${fbThrew.message}`);
    else if (fbRows.length === 2 && fbRows[0].title === 'Bad%ZZ Slug' && fbRows[1].title === 'Data Engineer Bremen') {
      pass('rheinmetall.parseVacancies() slug fallback tolerates a malformed percent-sequence and keeps the other card');
    } else {
      fail(`rheinmetall.parseVacancies() slug-fallback rows wrong: ${JSON.stringify(fbRows)}`);
    }
  }
} catch (e) {
  fail(`rheinmetall provider tests crashed: ${e.message}`);
}
