// tests/providers/prospective.test.mjs — provider-contract tests for prospective.ch
// career sites (providers/prospective.mjs). Fixtures are modelled on two layouts
// measured on 2026-12-09 (anonymised): the classic paged list with `itemlist_title`
// (`onclick="window.open('<url>')"`) and the modern one-page list with `itemlist_jobtitle`.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — prospective');

const mod = await import(pathToFileURL(join(ROOT, 'providers/prospective.mjs')).href);
const prospective = mod.default;
const { parseListPage } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const classic = (id, title, place = 'Springfield, Exampleland', host = 'direktlink.prospective.ch') => `
<div class="platform-item"><div class="alt1">
<div class="itemlist_bereich">Bereich|Area</div>
<div class="itemlist_title"><a href="#" onclick="window.open('https://${host}?view=${id}', '_blank', 'width='+screen.width+',location=no')">${title}</a></div>
<div class="itemlist_niederlassung">${place}</div><div class="linie">&nbsp;</div></div></div>`;
const modern = (path, title, place = 'Springfield, Exampleland, Exampleland') => `
<div class="platform-item"><div class="itemlist_content"><div class="section group"><div class="itemlist_jobtitle">
<a href="https://jobs.exampleco.example/${path}" target="_blank"
 title="${title}">${title}<span>80-100%</span></a></div></div>
<div class="work">Full-time <span>Permanent</span><div id="workplace"><img src="https://x.example/icon-map.svg" alt="Icon Map">
 ${place}
</div></div></div></div>`;
const pager = (next) => (next ? `<td><a href='/index.cfm?sprCd=en&wlgo=1&seq=${next}' class='backfor' title='Go to page ${next} of 9 pages'>${next}</a></td>` : '');
const listPage = (items, next) => `<html><body><div id="itemlist"><div class="platform-list-frame">${items.join('')}</div></div>${pager(next)}</body></html>`;

const entry = { name: 'ExampleCo', careers_url: 'https://exampleco.prospective.ch/' };
const base = 'https://exampleco.prospective.ch/index.cfm?sprCd=en&wlgo=1&seq=';
const ID1 = '2d2ae0c0-30c9-4ba6-b114-377369dee6b8';

check(prospective.id === 'prospective', 'id is "prospective"');

// ── detect ──
check(prospective.detect(entry)?.url === 'https://exampleco.prospective.ch/', 'detect() claims <tenant>.prospective.ch');
check(prospective.detect({ careers_url: 'https://exampleco.prospective.ch:8443/' })?.url === 'https://exampleco.prospective.ch/', 'detect() resolves the tenant by hostname and drops the port');
check(prospective.detect({ api: 'https://exampleco.prospective.ch/index.cfm?x=1' })?.url === 'https://exampleco.prospective.ch/', 'detect() honours api and ignores the path');
for (const bad of [
  { careers_url: 'https://exampleco.prospective.ch.evil.example/' },
  { careers_url: 'https://evil.example/exampleco.prospective.ch' },
  { careers_url: 'https://prospective.ch/' },
  { careers_url: 'https://www.prospective.ch/' },
  { careers_url: 'https://direktlink.prospective.ch/?view=abc' },
  { careers_url: 'http://exampleco.prospective.ch/' },
  { careers_url: 'https://u:p@exampleco.prospective.ch/' },
  { careers_url: 'https://jobs.exampleco.com/' },
  { api: 'https://a.prospective.ch/', careers_url: 'https://b.prospective.ch/' },
  { careers_url: 'junk' }, { careers_url: null }, { careers_url: 5 }, {}, null, undefined,
]) check(prospective.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── parser: classic and modern layouts ──
{
  const { jobs, markers } = parseListPage(listPage([
    classic(ID1, 'Interior Designer &amp; Upholsterer (a)'),
    classic('11111111-0000-0000-0000-000000000001', 'Off-vendor link', 'X', 'evil.example'),
    classic('11111111-0000-0000-0000-000000000002', '  '),
    classic('11111111-0000-0000-0000-000000000003', 'No place', ''),
  ]), 'ExampleCo');
  check(markers === 4 && jobs.length === 2, 'classic: rows with a blank title or a link off *.prospective.ch are dropped');
  check(jobs[0].title === 'Interior Designer & Upholsterer (a)' && jobs[0].url === `https://direktlink.prospective.ch/?view=${ID1}` && jobs[0].company === 'ExampleCo' && jobs[0].location === 'Springfield, Exampleland', 'classic: decoded title, absolute url, place');
  check(jobs[1].location === '', 'classic: no place stays empty');
  check(jobs.every((j) => !('postedAt' in j) && !('listingIdentity' in j)), 'no date or listingIdentity invented');

  const m = parseListPage(listPage([modern('careers/p-1', 'Product Manager &amp; Owner'), modern('careers/p-2', 'Analyst', '')]), 'ExampleCo');
  check(m.jobs.length === 2 && m.jobs[0].title === 'Product Manager & Owner' && m.jobs[0].url === 'https://jobs.exampleco.example/careers/p-1', 'modern: title attribute decoded, employer posting url kept');
  check(m.jobs[0].location === 'Springfield, Exampleland' && m.jobs[1].location === '', 'modern: workplace line without the icon, repeated country collapsed');
  const http = parseListPage(listPage([modern('x', 'T').replace('https://jobs', 'http://jobs')]), 'X');
  check(http.jobs.length === 0 && http.markers === 1, 'modern: a non-https posting link is dropped');
}

// ── empty vs broken ──
check(parseListPage(listPage([]), 'X').jobs.length === 0, 'a list container with no postings is an empty board');
{
  let msg = '';
  try { parseListPage('<html><body>Maintenance</body></html>', 'X'); } catch (e) { msg = e.message; }
  check(/not a prospective\.ch vacancy list/.test(msg), 'a page without the itemlist container throws');
  msg = '';
  try { parseListPage('', 'X'); } catch (e) { msg = e.message; }
  check(/not a prospective\.ch vacancy list/.test(msg), 'an empty body throws');
  const ctx = { fetchText: async () => listPage(['<div class="platform-item"><div class="itemlist_title">renamed markup</div></div>']), sleep: async () => {} };
  msg = '';
  try { await prospective.fetch(entry, ctx); } catch (e) { msg = e.message; }
  check(/markup changed/.test(msg), 'posting markers with no parseable row throw (markup change, not an empty board)');
}

// ── fetch ──
const makeCtx = (pages, log = []) => ({
  fetchText: async (url, opts) => {
    log.push({ url, opts });
    if (!pages.has(url)) throw Object.assign(new Error(`no fixture for ${url}`), { status: 404 });
    return pages.get(url);
  },
  sleep: async () => {},
});
{
  const log = [];
  const pages = new Map([
    [`${base}1`, listPage([classic(ID1, 'One'), classic('22222222-0000-0000-0000-000000000002', 'Two')], 2)],
    [`${base}2`, listPage([classic('33333333-0000-0000-0000-000000000003', 'Three'), classic(ID1, 'One again')])],
  ]);
  const jobs = await prospective.fetch(entry, makeCtx(pages, log));
  check(jobs.length === 3 && log.length === 2, 'classic: follows the pager to the last page and de-duplicates by url');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
}
{
  const log = [];
  const jobs = await prospective.fetch(entry, makeCtx(new Map([[`${base}1`, listPage([modern('a', 'A'), modern('b', 'B')])]]), log));
  check(jobs.length === 2 && log.length === 1, 'modern: a page with no link to a next page is the whole board (one request)');
}
{
  // A page 2 that repeats page 1 but links to page 3 does not end the walk.
  const log = [];
  const ID2 = '3e3bf1d1-41da-4cb7-c225-488470efc7c9';
  const jobs = await prospective.fetch(entry, makeCtx(new Map([[`${base}1`, listPage([classic(ID1, 'One')], 2)], [`${base}2`, listPage([classic(ID1, 'One')], 3)], [`${base}3`, listPage([classic(ID2, 'Two')])]]), log));
  check(jobs.length === 2 && log.length === 3 && !jobs.truncated, 'a duplicate-only page that links to the next page does not end the walk');
}
{
  // A `seq=2` outside the pager (an employer posting URL) is not an onward page.
  const log = [];
  const page1 = listPage([modern('a?seq=2', 'A')]);
  const jobs = await prospective.fetch(entry, makeCtx(new Map([[`${base}1`, page1]]), log));
  check(jobs.length === 1 && log.length === 1, 'seq=2 in a posting URL does not request a second page');
}
{
  // Pagination ends only on proof of the list's end (providers/_paginate.mjs): the
  // old code stopped silently at 30 pages (max_pages clamped to 100).
  const log = [];
  const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  // A paged board of PAGES pages, 10 postings each; the last page has no onward pager link.
  const board = (PAGES) => ({
    fetchText: async (url) => {
      log.push(url);
      const n = Number(new URL(url).searchParams.get('seq'));
      const items = Array.from({ length: 10 }, (_, i) => classic(id(n * 10 + i), `Job ${n}-${i}`));
      return listPage(items, n < PAGES ? n + 1 : undefined);
    },
    sleep: async () => {},
  });
  const errs = []; const err0 = console.error; console.error = (...a) => errs.push(a.join(' '));
  try {
    const big = await prospective.fetch(entry, board(300));
    check(big.length === 3000 && new Set(big.map((j) => j.url)).size === 3000 && log.length === 300 && !boardTruncation(big) && errs.length === 0, 'a 300-page board (10x the old 30-page default) is read whole, ending where the pager stops');
    log.length = 0;
    const three = await prospective.fetch({ ...entry, max_pages: 3 }, board(300));
    const t = boardTruncation(three);
    check(log.length === 3 && three.length === 30 && t?.reason === 'entry-limit' && errs.length === 1 && /ExampleCo partly read \(entry-limit/.test(errs[0]), 'entry max_pages is a reported partial read (entry-limit), never a silent one');
    log.length = 0; errs.length = 0;
    const probe = await prospective.fetch(entry, { ...board(300), maxPages: 1 });
    check(log.length === 1 && probe.length === 10 && !boardTruncation(probe) && errs.length === 0, 'ctx.maxPages: 1 issues exactly one list request and is not a truncation');
  } finally { console.error = err0; }
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const e0 = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let err;
  let kept;
  try {
    kept = await prospective.fetch(entry, { fetchText: async (url) => { if (url.endsWith('seq=2')) throw boom; return listPage([classic(ID1, 'One')], 2); }, sleep: async () => {} });
  } catch (e) { err = e; } finally { console.error = e0; }
  check(err === undefined && kept?.length === 1 && boardTruncation(kept)?.reason === 'fetch-error' && warned.length === 1, 'a failing later page keeps the page already read, reported partly read (fetch-error)');
  err = undefined;
  try { await prospective.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
  let calls = 0;
  let msg = '';
  try { await prospective.fetch({ name: 'X', careers_url: 'https://evil.example/' }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/expected an https <tenant>\.prospective\.ch/.test(msg) && calls === 0, 'an off-vendor host throws before any request');
}
