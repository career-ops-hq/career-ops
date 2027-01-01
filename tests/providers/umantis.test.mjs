// tests/providers/umantis.test.mjs — provider-contract tests for Abacus Umantis career
// sites (providers/umantis.mjs). Fixtures are modelled on two tenants measured on
// 2026-12-09 (anonymised): a table of `HSTableLinkSubTitle` links with a
// `table-navigation` element whose `initial-data-string` holds the pager's NextLink.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — umantis');

const mod = await import(pathToFileURL(join(ROOT, 'providers/umantis.mjs')).href);
const umantis = mod.default;
const { parseListPage } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nav = (next, active = 1, counts = {}) => `<table-navigation async-object-lang-id="1" initial-data-string="${esc(JSON.stringify({
  TableCurrentPage: 1,
  ...counts,
  NextLink: next ? { FieldIsActive: active, EnhancedUrl: `${next}#connectortable_66856`.replace(/&/g, '&amp;') } : { FieldIsActive: 0, EnhancedUrl: '' },
}))}"></table-navigation>`;
const row = (id, title, { extra = '', n = 1 } = {}) => `<tr class="tableaslist_contentrow1"><td><div class="tableaslist_cell"><span class="tableaslist_subtitle"><a href="/Vacancies/${id}/Description/${n}" target="_blank" class="HSTableLinkSubTitle" aria-label="x" id="link_${id}">${title}</a></span>${extra}<a href="/Vacancies/${id}/Application/CheckLogin/${n}" class="HSTableLink">Apply</a></div></td></tr>`;
const labelled = (label, value) => `<li><span class="visually-hidden" id="column_label_1">${label}</span><span class="column-value" id="column_value_1">${value}</span></li>`;
const page = (rows, next, counts) => `<html><body>${nav(next, 1, counts)}<table class="tableaslist">${rows.join('')}</table></body></html>`;

const HOST = 'recruitingapp-1234.de.umantis.com';
const entry = { name: 'ExampleCo', careers_url: `https://${HOST}/Jobs/1?lang=ger` };
const U = `https://${HOST}/Jobs/All`;
const N2 = '?tc66856=p2&_search_token66856=2003966559';
const N3 = '?tc66856=p3&_search_token66856=2003966559';

check(umantis.id === 'umantis', 'id is "umantis"');

// ── detect: vendor hosts only ──
check(umantis.detect(entry)?.url === U, 'detect() claims recruitingapp-<n>.de.umantis.com and rewrites the path to /Jobs/All');
check(umantis.detect({ api: 'https://recruitingapp-77.umantis.com/' })?.url === 'https://recruitingapp-77.umantis.com/Jobs/All', 'detect() also claims recruitingapp-<n>.umantis.com, via api');
for (const bad of [
  { careers_url: 'https://jobs.exampleco.com/Jobs/All' },
  { careers_url: 'https://career.exampleco.umantis.com/Jobs/All' },
  { careers_url: `https://${HOST}.evil.example/Jobs/All` },
  { careers_url: `https://evil.example/${HOST}/Jobs/All` },
  { careers_url: 'https://recruitingapp-x.de.umantis.com/' },
  { careers_url: `http://${HOST}/` },
  { careers_url: `https://u:p@${HOST}/` },
  { careers_url: `https://${HOST}:8443/` },
  { api: `https://${HOST}/`, careers_url: 'https://recruitingapp-9.de.umantis.com/' },
  { careers_url: 'junk' }, { careers_url: null }, { careers_url: 5 }, {}, null, undefined,
]) check(umantis.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── parser ──
{
  const { jobs, links, next } = parseListPage(page([
    row(11, 'R&amp;D Engineer (m/w/d)', { extra: '<span>Online seit: 25.11.2026</span>' }),
    row(12, 'Placed role', { extra: labelled('Standort', 'Springfield &amp; Co') }),
    row(13, 'Unlabelled columns', { extra: '<span class="tableaslist_subtitle">&nbsp;|&nbsp;Funktionsbereich: Entwicklung</span><span>&nbsp;|&nbsp;Chemnitz</span>' }),
    row(14, '  '),
    '<tr><td><a class="HSTableLinkSubTitle" href="//evil.example/Vacancies/1/Description/1">Off-host</a></td></tr>',
    '<tr><td><a class="HSTableLinkSubTitle" href="/Vacancies/x/Description/1">Bad id</a></td></tr>',
  ], N2), HOST, 'ExampleCo');
  check(links === 5 && jobs.length === 3, 'rows with a blank title, a protocol-relative or non-numeric link are dropped');
  const [a, b, c] = jobs;
  check(a.title === 'R&D Engineer (m/w/d)' && a.url === `https://${HOST}/Vacancies/11/Description/1` && a.company === 'ExampleCo', 'title decoded, absolute url rebuilt on the board host, company');
  check(a.postedAt === Date.UTC(2026, 10, 25), '"Online seit" date -> postedAt');
  check(b.location === 'Springfield & Co' && !('postedAt' in b), 'a labelled Standort column is the location');
  check(c.location === '', 'unlabelled columns are never read as a place');
  check(next === N2, 'the pager NextLink is read from table-navigation (double-encoded & decoded, fragment dropped)');
  check(jobs.every((j) => !('listingIdentity' in j)), 'no listingIdentity (the only id is inside the url)');
  check(parseListPage(page([row(1, 'T')], null), HOST, 'X').next === null, 'an inactive NextLink is the last page');
  check(parseListPage(page([row(1, 'T')], '?evil=1&x=2'), HOST, 'X').next === null, 'a NextLink that is not a tc<id>=p<n> query is ignored');
  try { parseListPage(`<html><table-navigation initial-data-string=""></table-navigation><table class="tableaslist">${row(1, 'T')}</table></html>`, HOST, 'X'); fail('an empty pager value should throw'); } catch (e) { check(/^umantis: .*not valid JSON/.test(e.message), 'an empty initial-data-string throws instead of reading as the last page'); }
  try { parseListPage(`<html><table-navigation initial-data-string="{not json"></table-navigation><table class="tableaslist">${row(1, 'T')}</table></html>`, HOST, 'X'); fail('a malformed pager should throw'); } catch (e) { check(/^umantis: .*not valid JSON/.test(e.message), 'a present but malformed pager throws instead of reading as the last page'); }
  try { parseListPage('<html><body>Umantis is down for maintenance</body></html>', HOST, 'X'); fail('a vendor-name-only page should throw'); } catch (e) { check(/not an Umantis job list/.test(e.message), 'a page that only names the vendor is not a job list'); }
}

// ── empty vs broken ──
check(parseListPage('<html><table class="tableaslist"></table></html>', HOST, 'X').jobs.length === 0, 'a marked page with no postings is an empty board');
{
  let msg = '';
  try { parseListPage('<html><body>Service unavailable</body></html>', HOST, 'X'); } catch (e) { msg = e.message; }
  check(/not an Umantis job list/.test(msg), 'a page without the table marker throws');
  msg = '';
  try { parseListPage('', HOST, 'X'); } catch (e) { msg = e.message; }
  check(/not an Umantis job list/.test(msg), 'an empty body throws');
  msg = '';
  try { await umantis.fetch(entry, { fetchText: async () => '<table class="tableaslist"><tr><td><a href="/Vacancies/5/Description/1">renamed class</a></td></tr></table>', sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/markup changed/.test(msg), 'vacancy links with no parseable row throw (markup change, not an empty board)');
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
    [U, page([row(1, 'One'), row(2, 'Two')], N2)],
    [`${U}${N2}`, page([row(3, 'Three'), row(1, 'One again')], N3)],
    [`${U}${N3}`, page([row(4, 'Four')], null)],
  ]);
  const jobs = await umantis.fetch(entry, makeCtx(pages, log));
  check(jobs.length === 4 && log.length === 3 && log[1].url === `${U}${N2}`, 'follows the pager NextLink to the last page and de-duplicates by url');
  check(log.map((c) => c.opts.redirect).join() === 'error,manual,manual', 'no request follows a redirect');
}
{
  const log = [];
  const pages = new Map([[U, page([row(1, 'One')], N2)], [`${U}${N2}`, page([row(1, 'One')], N3)], [`${U}${N3}`, page([row(5, 'Five')], null)]]);
  const jobs = await umantis.fetch(entry, makeCtx(pages, log));
  check(jobs.length === 2 && log.length === 3 && !jobs.truncated, 'a duplicate-only page with an active next link does not end the walk');
}
{
  const log = [];
  const endless = {
    fetchText: async (url) => { log.push(url); const n = Number(/tc66856=p(\d+)/.exec(url)?.[1] ?? 1); return page([row(n, `Job ${n}`)], `?tc66856=p${n + 1}&_search_token66856=1`); },
    sleep: async () => {},
  };
  const warn = console.warn; const warned = []; console.warn = (m) => warned.push(String(m));
  let three, huge, afterThree;
  try {
    three = await umantis.fetch({ ...entry, max_pages: 3 }, endless);
    afterThree = log.length;
    log.length = 0;
    huge = await umantis.fetch({ ...entry, max_pages: 100000 }, endless);
  } finally { console.warn = warn; }
  check(afterThree === 3 && three.length === 3, 'entry max_pages stops the walk');
  check(three.truncated?.reason === 'page-cap' && warned.some((m) => /raise max_pages/.test(m)), 'the cap is reported as truncated and warned');
  check(log.length === 200 && huge.length === 200, 'max_pages is clamped to the hard ceiling (200)');
  log.length = 0;
  const probe = await umantis.fetch(entry, { ...endless, maxPages: 1 });
  check(log.length === 1 && probe.length === 1 && !probe.truncated, 'ctx.maxPages: 1 issues exactly one list request and is not a truncation');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const warn = console.warn; const warned = []; console.warn = (m) => warned.push(String(m));
  let err;
  try {
    await umantis.fetch(entry, { fetchText: async (url) => { if (url.includes('tc66856=p2')) throw boom; return page([row(1, 'One')], N2); }, sleep: async () => {} });
  } catch (e) { err = e; } finally { console.warn = warn; }
  check(err === boom && warned.length === 0, 'a failing later page fails loud, unwrapped, with no truncation warning');
  err = undefined;
  try { await umantis.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
}

// ── end of the list: NextLink stays active on the last page ──
{
  const next = (html) => parseListPage(html, HOST, 'X').next;
  check(next(page([row(1, 'T')], N2, { TableTo: 5, TableTotalLines: 5 })) === null, 'a page that reaches TableTotalLines is the last page, whatever NextLink says');
  check(next(page([row(1, 'T')], N2, { TableTo: 20, TableTotalLines: 25 })) === N2, 'a page short of TableTotalLines links onward');
  for (const unknown of [null, '', 0, '0', '1.234']) check(next(page([row(1, 'T')], N2, { TableTo: 10, TableTotalLines: unknown })) === N2, `a total of ${JSON.stringify(unknown)} is unknown and links onward`);

  const log = [];
  const pages = new Map([
    [U, page([row(1, 'One')], N2, { TableTo: 1, TableTotalLines: null })],
    [`${U}${N2}`, page([row(2, 'Two')], N3, { TableTo: 2, TableTotalLines: 2 })],
  ]);
  const jobs = await umantis.fetch({ ...entry, max_pages: 2 }, makeCtx(pages, log));
  check(jobs.length === 2 && log.length === 2 && !jobs.truncated, 'the walk stops at the total, without a request past the end or a page-cap mark');
}
{
  const redirectTo = (location, total = null) => ({
    fetchText: async (url) => {
      if (url.includes('tc66856=p2')) throw Object.assign(new Error('HTTP 302'), { status: 302, location });
      return page([row(1, 'One'), row(2, 'Two')], N2, { TableTo: 2, TableTotalLines: total });
    },
    sleep: async () => {},
  });
  for (const ok of ['/Jobs/All?tc66856=p1&_search_token66856=2003966559', `${U}?tc66856=p1`]) {
    const jobs = await umantis.fetch(entry, redirectTo(ok));
    check(jobs.length === 2 && !jobs.truncated, `a later page redirecting to ${ok} ends the list and keeps the pages read`);
  }
  const short = await umantis.fetch(entry, redirectTo('/Jobs/All?tc66856=p1', 5));
  check(short.length === 2 && short.truncated?.reason === 'short-page' && short.truncated.total === 5, 'a list that ends before its own total is kept and marked partly read');
  for (const bad of ['/Login', '/Login?tc66856=p1', '/Jobs/All', '/Jobs/All?tc99=p1', '/Jobs/All?tc66856=p3', 'https://evil.example/Jobs/All?tc66856=p1', 'http://[', null]) {
    let err;
    try { await umantis.fetch(entry, redirectTo(bad)); } catch (e) { err = e; }
    check(err?.status === 302, `a later page redirecting to ${bad} still fails`);
  }
  let err;
  try { await umantis.fetch(entry, { fetchText: async () => { throw Object.assign(new Error('HTTP 302'), { status: 302, location: '/Jobs/All?tc66856=p1' }); }, sleep: async () => {} }); } catch (e) { err = e; }
  check(err?.status === 302, 'a redirect on the first page is a failure, not an empty board');
}

// ── branded host (explicit provider): validated before any request ──
{
  const log = [];
  const branded = { name: 'X', provider: 'umantis', careers_url: 'https://jobs.exampleco.example.com/Jobs/All?lang=eng' };
  const jobs = await umantis.fetch(branded, makeCtx(new Map([['https://jobs.exampleco.example.com/Jobs/All', page([row(1, 'A')])]]), log));
  check(jobs.length === 1 && jobs[0].url === 'https://jobs.exampleco.example.com/Vacancies/1/Description/1' && log[0].url === 'https://jobs.exampleco.example.com/Jobs/All', 'a branded host is read from /Jobs/All on that host; the entry path and query are discarded');
  check(umantis.detect(branded) === null, 'a branded host is never auto-claimed');
  for (const bad of ['http://jobs.exampleco.example.com/', 'https://u:p@jobs.exampleco.example.com/', 'https://jobs.exampleco.example.com:8443/', 'https://10.0.0.1/', 'https://0x7f000001/', 'https://localhost/', 'https://jobs.corp.internal/', 'junk', undefined]) {
    let calls = 0;
    let msg = '';
    try { await umantis.fetch({ name: 'X', provider: 'umantis', careers_url: bad }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (e) { msg = e.message; }
    check(/public named https host/.test(msg) && calls === 0, `${JSON.stringify(bad)} throws before any request`);
  }
}
