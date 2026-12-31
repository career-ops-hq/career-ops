// tests/providers/prospective.test.mjs — provider-contract tests for prospective.ch
// career sites (providers/prospective.mjs). Anonymised fixtures model the classic
// and modern HTML lists and the JavaScript Career Center's public jobs feed.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import assert from 'node:assert/strict';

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
const makeCtx = (pages, log = []) => {
  const request = async (url, opts, type) => {
    log.push({ url, opts });
    if (!pages.has(url)) throw Object.assign(new Error(`no fixture for ${url}`), { status: 404 });
    assert.equal(typeof pages.get(url), type);
    return pages.get(url);
  };
  return {
    fetchText: (url, opts) => request(url, opts, 'string'),
    fetchJson: (url, opts) => request(url, opts, 'object'),
    sleep: async () => {},
  };
};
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
  // The provider's own ceilings, whatever the pager claims.
  const log = [];
  const endless = {
    fetchText: async (url) => { log.push(url); const n = Number(new URL(url).searchParams.get('seq')); return listPage([classic(`00000000-0000-0000-0000-${String(n).padStart(12, '0')}`, `Job ${n}`)], n + 1); },
    sleep: async () => {},
  };
  const warn = console.warn; const warned = []; console.warn = (m) => warned.push(String(m));
  let three, huge, afterThree;
  try {
    three = await prospective.fetch({ ...entry, max_pages: 3 }, endless);
    afterThree = log.length;
    log.length = 0;
    huge = await prospective.fetch({ ...entry, max_pages: 100000 }, endless);
  } finally { console.warn = warn; }
  check(afterThree === 3 && three.length === 3, 'entry max_pages stops the walk');
  check(three.truncated?.reason === 'page-cap' && warned.some((m) => /raise max_pages/.test(m)), 'the cap is reported as truncated and warned');
  check(log.length === 100 && huge.length === 100, 'max_pages is clamped to the hard ceiling (100)');
  log.length = 0;
  const probe = await prospective.fetch(entry, { ...endless, maxPages: 1 });
  check(log.length === 1 && probe.length === 1 && !probe.truncated, 'ctx.maxPages: 1 issues exactly one list request and is not a truncation');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const warn = console.warn; const warned = []; console.warn = (m) => warned.push(String(m));
  let err;
  try {
    await prospective.fetch(entry, { fetchText: async (url) => { if (url.endsWith('seq=2')) throw boom; return listPage([classic(ID1, 'One')], 2); }, sleep: async () => {} });
  } catch (e) { err = e; } finally { console.warn = warn; }
  check(err === boom && warned.length === 0, 'a failing later page fails loud, unwrapped, with no truncation warning');
  err = undefined;
  try { await prospective.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
  let calls = 0;
  let msg = '';
  try { await prospective.fetch({ name: 'X', careers_url: 'https://evil.example/' }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/expected an https <tenant>\.prospective\.ch/.test(msg) && calls === 0, 'an off-vendor host throws before any request');
}

// Career Center, discovered on a tenant or configured on a branded site.
const api = 'https://ohws.prospective.ch/public/v1/medium/123/jobs';
const branded = { name: 'ExampleCo', careers_url: 'https://jobs.exampleco.example/', provider: 'prospective', api };
const script = '<script type="module" crossorigin src="/careercenter/123/static/index-Ab_c.js"></script>';
const shell = `<html><head>${script}</head><body><div id="root"></div></body></html>`;
const pageUrl = offset => `${api}?lang=en&offset=${offset}&limit=96`;
const row = {
  id: '001', title: 'Research &amp; Development', language: 'de',
  links: { directlink: 'https://jobs.exampleco.example/one#top' },
  szas: { 'sza_location.city': 'Zürich', 'sza_location.country': 'Schweiz', sza_introduction: 'Excerpt' },
  start_date: '2026-01-01',
};
const page = (offset, total, jobs) => ({ medium_id: '123', offset, total, jobs });
{
  const log = [];
  const pages = new Map([
    [`${base}1`, shell],
    [pageUrl(0), page(0, 4, [row, { ...row, id: '002', links: { directlink: 'http://jobs.exampleco.example/bad' } }])],
    [pageUrl(2), page(2, 4, [{ ...row, links: { directlink: 'https://jobs.exampleco.example/alias' } }])],
    [pageUrl(3), page(3, 4, [
      { id: ' 002', title: 'Analyst', links: { directlink: 'https://jobs.exampleco.example/two' }, szas: { sza_employment_type: 'Unknown' } },
    ])],
  ]);
  const jobs = await prospective.fetch(entry, makeCtx(pages, log));
  assert.deepEqual([...jobs], [
    { title: 'Research & Development', company: 'ExampleCo', url: 'https://jobs.exampleco.example/one',
      location: 'Zürich, Schweiz', language: 'de',
      listingIdentity: { ats_provider: 'prospective', board_slug: '123', posting_id: '001' } },
    { title: 'Analyst', company: 'ExampleCo', url: 'https://jobs.exampleco.example/two', location: '' },
  ]);
  check(log.length === 4 && log.every(c => c.opts.redirect === 'error'), 'Career Center: a duplicate-only page still advances by the raw row count');
  check(jobs.truncated?.reason === 'short-read' && jobs.truncated.fetched === 2 && jobs.truncated.total === 4,
    'Career Center: discarded and repeated rows leave a partial board');
  const { markOfferSeen, isOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const seen = new Set();
  markOfferSeen({ ...jobs[0] }, seen);
  check(isOfferSeen({ ...jobs[0], url: 'https://jobs.exampleco.example/renamed' }, seen),
    'the scanner recognises the same posting after its URL changes');
  const probeLog = [];
  const probe = await prospective.fetch(entry, { ...makeCtx(pages, probeLog), maxPages: 1 });
  check(probe.length === 1 && probeLog.length === 2 && !probe.truncated, 'the shell does not spend the one-page probe budget');
}
{
  const pages = new Map(Array.from({ length: 31 }, (_, i) => [
    pageUrl(i), page(i, 31, [{ ...row, id: String(i), links: { directlink: `https://jobs.exampleco.example/${i}` } }]),
  ]));
  const warn = console.warn;
  const warnings = [];
  console.warn = msg => warnings.push(msg);
  try {
    const jobs = await prospective.fetch(branded, makeCtx(pages));
    assert.deepEqual(jobs.truncated, { reason: 'page-cap', fetched: 30, total: 31 });
    const ctx = makeCtx(pages);
    const unavailable = Object.assign(new Error('HTTP 503'), { status: 503 });
    await assert.rejects(prospective.fetch(branded, {
      ...ctx, maxPages: 1, fetchJson: async () => { throw unavailable; },
    }), err => err === unavailable);
    await assert.rejects(prospective.fetch(branded, {
      ...ctx,
      fetchJson: async (url, opts) => {
        if (url === pageUrl(1)) throw unavailable;
        return ctx.fetchJson(url, opts);
      },
    }), err => err === unavailable);
  } finally { console.warn = warn; }
  check(warnings.filter(m => /raise max_pages/.test(m)).length === 1, 'only a page cap warns to raise max_pages, a later fetch failure propagates');
  check(prospective.detect(branded)?.url === api && !prospective.detect({ api }) && !prospective.detect({ careers_url: api }), 'the API requires explicit provider selection');
  const log = [];
  await assert.rejects(prospective.fetch({ ...branded, api: api.replace('.ch/', '.ch.evil.example/') }, makeCtx(pages, log)));
  check(log.length === 0, 'a lookalike medium host fails before any request');
}
{
  for (const html of [`<!--${script}-->`, shell + script.replace('123', '456')]) {
    await assert.rejects(prospective.fetch(entry, makeCtx(new Map([[`${base}1`, html]]))), /no itemlist/);
  }
  const html = listPage([modern('one', 'HTML')]) + script;
  const jobs = await prospective.fetch(entry, makeCtx(new Map([[`${base}1`, html]])));
  const laterShell = new Map([[`${base}1`, listPage([classic(ID1, 'One')], 2)], [`${base}2`, shell]]);
  await assert.rejects(prospective.fetch(entry, makeCtx(laterShell)), /no itemlist/);
  check(jobs[0]?.title === 'HTML', 'only an unambiguous script on a page without an itemlist selects the API');
  const read = body => prospective.fetch(branded, makeCtx(new Map([[pageUrl(0), body]])));
  const typed = await read(page(0, 1, [{ ...row, szas: { sza_employment_type: 'Befristet' } }]));
  check(typed[0]?.employmentType === 'temporary' && !typed.truncated, 'Career Center: a complete board preserves the employment type');
  assert.deepEqual(await read(page(0, 0, [])), []);
  await assert.rejects(read({ ...page(0, 1, [row]), medium_id: '456' }), /medium/);
  await assert.rejects(read(page(0, 1, [])), /no valid postings/);
  pass('a confirmed empty board succeeds, a wrong medium or premature empty page fails');
}
{
  const second = { id: '002', title: 'Analyst', links: { directlink: 'https://jobs.exampleco.example/two' } };
  const pages = new Map([
    [pageUrl(0), page(0, 3, [row])],
    [pageUrl(1), page(1, 2, [second])],
  ]);
  const jobs = await prospective.fetch(branded, makeCtx(pages));
  assert.deepEqual(jobs.map(job => job.title), ['Research & Development', 'Analyst']);
  assert.deepEqual(jobs.truncated, { reason: 'total-changed', fetched: 2, total: 3 });
  pages.set(pageUrl(0), page(0, 2, [{ ...row, links: {} }]));
  const recovered = await prospective.fetch(branded, makeCtx(pages));
  check(recovered.length === 1 && recovered[0].title === 'Analyst' && recovered.truncated?.reason === 'short-read',
    'Career Center: an unusable first page does not hide valid postings on the next page');
  pages.set(pageUrl(0), page(0, 3, [row, second]));
  pages.set(pageUrl(2), page(2, 1, []));
  const shrunk = await prospective.fetch(branded, makeCtx(pages));
  check(shrunk.length === 2 && shrunk.truncated?.reason === 'total-changed',
    'Career Center: a shrinking board keeps the last valid postings even when the next offset is past the end');
  pages.set(pageUrl(2), page(2, 3, []));
  const short = await prospective.fetch(branded, makeCtx(pages));
  check(short.length === 2 && short.truncated?.reason === 'short-read',
    'Career Center: an empty later page preserves the postings already read');
}
