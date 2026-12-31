// tests/providers/hrlab.test.mjs — provider-contract tests for HRlab career pages
// (providers/hrlab.mjs). Fixtures are modelled on a board measured on 2026-12-09
// (anonymised): `<a href="/en/jobs/<tenant>/<id>"><h3>title</h3><span>free text</span></a>`
// cards, and a posting page with an "Online since" line, an about-list and the text.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — hrlab');

const mod = await import(pathToFileURL(join(ROOT, 'providers/hrlab.mjs')).href);
const hrlab = mod.default;
const { parseListPage, parsePostingPage } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const card = (id, title, note = 'Full-time - Springfield - Hybrid', slug = 'exampleco', lang = 'en') => `
 <div class="flex flex-gap-600"><a class="[ link ] [ flow flex-grow ]" data-style="plain" href="/${lang}/jobs/${slug}/${id}">
 <h3>
 ${title}
 </h3>
 <span>
 ${note}
 </span>
</a> <div class="flex-shrink-0"><a class="[ button ]" href="/${lang}/jobs/${slug}/${id}">Go to Vacancy</a></div></div>`;
const list = (cards) => `<html><head><title>Current Vacancies | ExampleCo</title></head><body><footer>powered by HRlab</footer>
<div class="card"><h2>${cards.length} Vacancies</h2><div class="divider">${cards.join('')}</div></div></body></html>`;

const LIST = list([
  card(101, 'Customer Service Agent (m/w/d)'),
  card(102, 'R&amp;D Engineer &#8211; Optics', 'A sentence instead of a place.', 'exampleco', 'de'),
  card(101, 'Duplicate of the first'),
  card(103, 'Other tenant', 'x', 'othertenant'),
  card(104, '  '),
]);

const POSTING = `<html><body><footer>HRlab</footer><article class='card main flow' >
 <h1 class="[ h2 ]">Customer Service Agent</h1>
 <span class="md-hidden-inline" >Online since 03/11/2026</span>
 <div class='[ inline-details ] [ md-hidden ]'><div class="about-list">
  <div class="about-item"><div class="about-text"><b>Employment type</b><span class='block'>Permanent</span></div></div>
  <div class="about-item"><div class="about-text"><b>Location</b><span class='block'>Garching bei M&uuml;nchen</span></div></div>
 </div></div>
 <p><strong>Your chance</strong> to join us &amp; grow.</p><ul><li>Phone support</li></ul>
 <a href="/en/jobs/exampleco/101/apply">Apply now</a>
</article></body></html>`;

const entry = { name: 'ExampleCo', careers_url: 'https://app.hrlab.de/en/jobs/exampleco' };
const U = 'https://app.hrlab.de/en/jobs/exampleco';

check(hrlab.id === 'hrlab', 'id is "hrlab"');

// ── detect ──
check(hrlab.detect(entry)?.url === U, 'detect() claims app.hrlab.de/<lang>/jobs/<tenant>');
check(hrlab.detect({ careers_url: 'https://app.hrlab.de/de/jobs/exampleco/101' })?.url === U, 'detect() takes the tenant from a posting URL, any language');
check(hrlab.detect({ api: 'https://app.hrlab.de/jobs/exampleco' })?.url === U, 'detect() accepts the path without a language segment, and api');
for (const bad of [
  { careers_url: 'https://app.hrlab.de/en/jobs/' },
  { careers_url: 'https://app.hrlab.de/en/careers/exampleco' },
  { careers_url: 'http://app.hrlab.de/en/jobs/exampleco' },
  { careers_url: 'https://app.hrlab.de.evil.example/en/jobs/exampleco' },
  { careers_url: 'https://evil.example/app.hrlab.de/en/jobs/exampleco' },
  { careers_url: 'https://user:pw@app.hrlab.de/en/jobs/exampleco' },
  { careers_url: 'https://app.hrlab.de:8443/en/jobs/exampleco' },
  { careers_url: 'https://www.hrlab.de/' },
  { api: 'https://app.hrlab.de/en/jobs/a', careers_url: 'https://app.hrlab.de/en/jobs/b' },
  { careers_url: 'junk' }, { careers_url: null }, { careers_url: 5 }, {}, null, undefined,
]) check(hrlab.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── list parser ──
{
  const jobs = parseListPage(LIST, 'exampleco', 'ExampleCo');
  check(jobs.length === 2, 'parses each vacancy once; other tenants, duplicates and blank titles are dropped');
  check(jobs[0].title === 'Customer Service Agent (m/w/d)' && jobs[0].url === `${U}/101` && jobs[0].company === 'ExampleCo', 'title, rebuilt absolute url, company');
  check(jobs[1].title === 'R&D Engineer – Optics' && jobs[1].url === `${U}/102`, 'entities decoded; a /de/ link is rebuilt on the /en/ path');
  check(jobs.every((j) => j.location === '' && !('postedAt' in j) && !('listingIdentity' in j)), 'the free-text line is never read as a place; no date or identity invented');
}

// ── empty vs broken ──
check(parseListPage(list([]), 'exampleco', 'X').length === 0, 'an HRlab page with no vacancies is an empty board');
for (const [label, html, re] of [
  ['a page that is not HRlab', '<html><body>Service unavailable</body></html>', /not an HRlab page/],
  ['an empty body', '', /not an HRlab page/],
  ['vacancy links with no parseable card', '<footer>HRlab</footer><a href="/en/jobs/exampleco/101">no heading</a>', /markup changed/],
]) {
  let msg = '';
  try { parseListPage(html, 'exampleco', 'X'); } catch (e) { msg = e.message; }
  check(re.test(msg), `${label} throws`);
}

// ── posting parser ──
{
  const d = parsePostingPage(POSTING);
  check(d.location === 'Garching bei München', 'location from the about-list, entity decoded');
  check(d.postedAt === Date.UTC(2026, 10, 3), 'dd/mm/yyyy "Online since" -> postedAt');
  check(/^Your chance to join us & grow\./.test(d.description) && /Phone support/.test(d.description) && !/Apply now|Customer Service Agent|Online since|Permanent/.test(d.description), 'description is the text only: no title, date, about-list or apply link');
  const de = parsePostingPage('<article><span>Online seit 25.12.2026</span><p>Text</p></article>');
  check(de.postedAt === Date.UTC(2026, 11, 25) && de.location === '', 'German "Online seit" date; a missing location is empty');
  const none = parsePostingPage('<article><span>Online since 99/99/9999</span></article>');
  check(!('postedAt' in none) || Number.isFinite(none.postedAt), 'an impossible date never yields NaN');
  check(parsePostingPage('').description === '' && parsePostingPage(null).location === '', 'an empty or missing page yields empty fields');
}

// ── fetch ──
const makeCtx = (pages, log = []) => ({
  fetchText: async (url, opts) => {
    log.push({ url, opts });
    if (!pages.has(url)) throw Object.assign(new Error(`no fixture for ${url}`), { status: 404 });
    const v = pages.get(url);
    if (v instanceof Error) throw v;
    return v;
  },
  sleep: async () => {},
});
{
  const log = [];
  const jobs = await hrlab.fetch(entry, makeCtx(new Map([[U, LIST]]), log));
  check(jobs.length === 2 && log.length === 1 && log[0].url === U, 'default path: one list request, no per-posting requests');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
}
{
  const log = [];
  const pages = new Map([[U, LIST], [`${U}/101`, POSTING], [`${U}/102`, Object.assign(new Error('HTTP 404'), { status: 404 })]]);
  const slept = [];
  const ctx = { ...makeCtx(pages, log), sleep: async (ms) => { slept.push(ms); } };
  const jobs = await hrlab.fetch({ ...entry, hrlab: { fetchDetails: true } }, ctx);
  check(log.length === 3 && log.slice(1).every((c) => c.opts.redirect === 'error'), "detail requests also pass redirect: 'error'");
  check(jobs[0].location === 'Garching bei München' && jobs[0].postedAt === Date.UTC(2026, 10, 3) && /Phone support/.test(jobs[0].description), 'fetchDetails fills location, date and description');
  check(jobs[1].title === 'R&D Engineer – Optics' && jobs[1].location === '' && !('description' in jobs[1]), 'a failed detail fetch is caught and the card row stays intact');
  check(slept.length >= 1, 'detail requests are paced with the shared sleep');

  log.length = 0;
  await hrlab.fetch({ ...entry, hrlab: { fetchDetails: true, detailLimit: 1 } }, makeCtx(pages, log));
  check(log.length === 2, 'detailLimit caps the number of detail requests');
  log.length = 0;
  await hrlab.fetch({ ...entry, hrlab: { fetchDetails: true } }, { ...makeCtx(pages, log), maxPages: 1 });
  check(log.length === 1, 'ctx.maxPages (health probe): one list request and no detail requests');
  log.length = 0;
  await hrlab.fetch({ ...entry, hrlab: { fetchDetails: 'yes', detailLimit: 'x' } }, makeCtx(pages, log));
  check(log.length === 1, 'fetchDetails must be exactly true; the detail loop is off by default');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  let err;
  try { await hrlab.fetch(entry, makeCtx(new Map([[U, boom]]), [])); } catch (e) { err = e; }
  check(err === boom, 'a list fetch failure propagates unwrapped');
  let calls = 0;
  let msg = '';
  try { await hrlab.fetch({ name: 'X', careers_url: 'https://evil.example/en/jobs/x' }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/expected an https:\/\/app\.hrlab\.de/.test(msg) && calls === 0, 'an off-vendor host throws before any request');
}
