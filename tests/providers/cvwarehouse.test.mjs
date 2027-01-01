// tests/providers/cvwarehouse.test.mjs — provider-contract tests for CVWarehouse job
// pages (providers/cvwarehouse.mjs). The fixture is modelled on a page measured on
// 2026-12-09 (anonymised): one `div[data-item-collection]` block per posting, its
// `data-filter-*` attributes carrying city, title and text, then `a.jobLink`.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — cvwarehouse');

const mod = await import(pathToFileURL(join(ROOT, 'providers/cvwarehouse.mjs')).href);
const cvw = mod.default;
const { parseJobPage } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const GUID = '00000000-1111-2222-3333-444444444444';
const block = (id, slug, title, { city = 'Springfield', text = 'Line one\nLine two' } = {}) => `
<div data-item-collection="jobCollection-${id}"
     data-filter-country="22"
     data-filter-city="${city}"
     data-filter-keywordsearchtitle="${title}"
     data-filter-keywordsearchdescription="${text}"
     class="">
  <div class="jobItem list"><a class="jobLink" data-item="readmore" data-jobid="${id}" data-titleslug="${slug}" href="?companyGuid=${GUID}&amp;job=${id}"><span>${title}</span></a></div>
</div>`;
const page = (blocks) => `<html><body><div id="no-jobs-on-filter" class="hidden"></div>${blocks.join('')}</body></html>`;
const PAGE = page([
  block(101, 'Systems-Engineer', 'Systems Engineer', { text: 'About us &amp;amp; more.\nWe&#39;re hiring.' }),
  block(102, 'R-and-D', 'R&amp;D Lead', { city: 'M&uuml;nchen' }),
  block(101, 'Systems-Engineer', 'Duplicate'),
  block('x7', 'bad-id', 'Non numeric id'),
  block(104, 'blank', '  '),
]);
const entry = { name: 'ExampleCo', careers_url: `https://jobpage.cvwarehouse.com/?companyGuid=${GUID}` };
const U = `https://jobpage.cvwarehouse.com/?companyGuid=${GUID}&lang=en-US`;

check(cvw.id === 'cvwarehouse', 'id is "cvwarehouse"');

// ── detect ──
check(cvw.detect(entry)?.url === `https://jobpage.cvwarehouse.com/?companyGuid=${GUID}`, 'detect() claims jobpage.cvwarehouse.com/?companyGuid=<guid>');
check(cvw.detect({ api: `${U}&job=5` })?.url?.includes(GUID), 'detect() reads the guid from api, any other query');
check(cvw.detect({ careers_url: entry.careers_url.toUpperCase().replace('HTTPS://JOBPAGE.CVWAREHOUSE.COM/?COMPANYGUID', 'https://jobpage.cvwarehouse.com/?companyGuid') })?.url?.includes(GUID), 'detect() lower-cases the guid');
for (const bad of [
  { careers_url: 'https://jobpage.cvwarehouse.com/' },
  { careers_url: 'https://jobpage.cvwarehouse.com/?companyGuid=not-a-guid' },
  { careers_url: `http://jobpage.cvwarehouse.com/?companyGuid=${GUID}` },
  { careers_url: `https://jobpage.cvwarehouse.com.evil.example/?companyGuid=${GUID}` },
  { careers_url: `https://evil.example/?companyGuid=${GUID}` },
  { careers_url: `https://evil.example/jobpage.cvwarehouse.com/?companyGuid=${GUID}` },
  { careers_url: `https://u:p@jobpage.cvwarehouse.com/?companyGuid=${GUID}` },
  { careers_url: `https://jobpage.cvwarehouse.com:8443/?companyGuid=${GUID}` },
  { careers_url: `https://www.exampleco.com/careers?companyGuid=${GUID}` },
  { api: `https://jobpage.cvwarehouse.com/?companyGuid=${GUID}`, careers_url: 'https://jobpage.cvwarehouse.com/?companyGuid=11111111-1111-1111-1111-111111111111' },
  { careers_url: 'junk' }, { careers_url: null }, { careers_url: 5 }, {}, null, undefined,
]) check(cvw.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── parser ──
{
  const jobs = parseJobPage(PAGE, GUID, 'ExampleCo');
  check(jobs.length === 2, 'parses each posting once; non-numeric ids, blank titles and duplicates are dropped');
  const [a, b] = jobs;
  check(a.title === 'Systems Engineer' && a.company === 'ExampleCo' && a.location === 'Springfield', 'title, company, city');
  check(a.url === `https://jobpage.cvwarehouse.com/?companyGuid=${GUID}&lang=en-US&job=101&q=Systems-Engineer&api=false`, 'url rebuilt on the vendor host from guid, id and slug');
  check(/^About us & more\./.test(a.description) && /We're hiring\./.test(a.description), 'description is the full text from the page, entities decoded');
  check(b.title === 'R&D Lead' && b.location === 'München', 'title and city entities decoded');
  check(JSON.stringify(a.listingIdentity) === JSON.stringify({ ats_provider: 'cvwarehouse', board_slug: GUID, posting_id: '101' }), 'listingIdentity is the payload job id');
  check(jobs.every((j) => !('postedAt' in j)), 'no date invented');
}

// ── empty vs broken ──
check(parseJobPage(page([]), GUID, 'X').length === 0, 'a job page with no postings is an empty board');
for (const [label, html, re] of [
  ['a page that is not a CVWarehouse job page', '<html><body>Not found</body></html>', /not a CVWarehouse job page/],
  ['an empty body', '', /not a CVWarehouse job page/],
  ['job links with no parseable block', '<div id="no-jobs-on-filter"></div><a class="jobLink" data-jobid="1">x</a>', /markup changed/],
]) {
  let msg = '';
  try { parseJobPage(html, GUID, 'X'); } catch (e) { msg = e.message; }
  check(re.test(msg), `${label} throws`);
}

// ── fetch ──
{
  const log = [];
  const ctx = { fetchText: async (url, opts) => { log.push({ url, opts }); return PAGE; }, sleep: async () => {} };
  const jobs = await cvw.fetch(entry, ctx);
  check(jobs.length === 2 && log.length === 1 && log[0].url === U, 'fetch reads the one job page');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
  log.length = 0;
  await cvw.fetch(entry, { ...ctx, maxPages: 1 });
  check(log.length === 1, 'ctx.maxPages: 1 issues exactly one request');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  let err;
  try { await cvw.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
  let calls = 0;
  let msg = '';
  try { await cvw.fetch({ name: 'X', careers_url: 'https://evil.example/' }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/expected an https:\/\/jobpage\.cvwarehouse\.com/.test(msg) && calls === 0, 'an off-vendor host throws before any request');
}
