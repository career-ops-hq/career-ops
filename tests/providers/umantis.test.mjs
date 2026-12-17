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
const nav = (next, active = 1) => `<table-navigation async-object-lang-id="1" initial-data-string="${esc(JSON.stringify({
  TableCurrentPage: 1,
  NextLink: next ? { FieldIsActive: active, EnhancedUrl: `${next}#connectortable_66856`.replace(/&/g, '&amp;') } : { FieldIsActive: 0, EnhancedUrl: '' },
}))}"></table-navigation>`;
const row = (id, title, { extra = '', n = 1 } = {}) => `<tr class="tableaslist_contentrow1"><td><div class="tableaslist_cell"><span class="tableaslist_subtitle"><a href="/Vacancies/${id}/Description/${n}" target="_blank" class="HSTableLinkSubTitle" aria-label="x" id="link_${id}">${title}</a></span>${extra}<a href="/Vacancies/${id}/Application/CheckLogin/${n}" class="HSTableLink">Apply</a></div></td></tr>`;
const labelled = (label, value) => `<li><span class="visually-hidden" id="column_label_1">${label}</span><span class="column-value" id="column_value_1">${value}</span></li>`;
const page = (rows, next) => `<html><body>${nav(next)}<table class="tableaslist">${rows.join('')}</table></body></html>`;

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
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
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
  const err = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let three;
  try {
    three = await umantis.fetch({ ...entry, max_pages: 3 }, endless);
  } finally { console.error = err; }
  check(log.length === 3 && three.length === 3, 'entry max_pages stops the walk');
  check(three.truncated?.reason === 'entry-limit' && warned.length === 1 && /ExampleCo partly read \(entry-limit/.test(warned[0]), 'entry max_pages is a reported partial read (entry-limit), never a silent one');
  log.length = 0;
  const probe = await umantis.fetch(entry, { ...endless, maxPages: 1 });
  check(log.length === 1 && probe.length === 1 && !probe.truncated, 'ctx.maxPages: 1 issues exactly one list request and is not a truncation');
}
{
  // No page cap (old: 50 default, 200 hard ceiling): a 600-page / 6,000-vacancy board is read whole.
  const log = [];
  const LAST = 600;
  const board = {
    fetchText: async (url) => {
      log.push(url);
      const n = Number(/tc66856=p(\d+)/.exec(url)?.[1] ?? 1);
      return page(Array.from({ length: 10 }, (_, i) => row((n - 1) * 10 + i + 1, `Job ${n}-${i}`)), n < LAST ? `?tc66856=p${n + 1}&_search_token66856=1` : null);
    },
    sleep: async () => {},
  };
  const err = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let jobs;
  try { jobs = await umantis.fetch(entry, board); } finally { console.error = err; }
  check(jobs.length === 6000 && new Set(jobs.map((j) => j.url)).size === 6000 && log.length === LAST && !jobs.truncated && warned.length === 0, 'a 600-page board (3x the old 200-page ceiling) is read whole, ending on the inactive NextLink');
  // A pager that links back to a page already read ends the walk as a loop, not partial.
  log.length = 0;
  const loop = new Map([[U, page([row(1, 'One')], N2)], [`${U}${N2}`, page([row(2, 'Two')], N2)]]);
  const looped = await umantis.fetch(entry, makeCtx(loop, log));
  check(looped.length === 2 && log.length === 3 && !looped.truncated, 'a pager that links back to an already-read page ends the walk');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const errLog = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let err; let got;
  try {
    got = await umantis.fetch(entry, { fetchText: async (url) => { if (url.includes('tc66856=p2')) throw boom; return page([row(1, 'One')], N2); }, sleep: async () => {} });
  } catch (e) { err = e; } finally { console.error = errLog; }
  check(!err && got?.length === 1 && got.truncated?.reason === 'fetch-error' && warned.some((w) => /partly read \(fetch-error/.test(w)), 'a failing later page keeps page 1 and is reported partly read (fetch-error)');
  err = undefined;
  try { await umantis.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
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
