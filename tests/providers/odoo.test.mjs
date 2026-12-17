// tests/providers/odoo.test.mjs — provider-contract tests for Odoo Recruitment
// websites (providers/odoo.mjs). Fixtures are modelled on a tenant measured on
// 2026-12-09 (anonymised): `/jobs/<slug>-<id>` cards with an `<h3>`, a schema.org
// address and a department line; the older `/jobs/detail/...` form with a street address.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — odoo');

const mod = await import(pathToFileURL(join(ROOT, 'providers/odoo.mjs')).href);
const odoo = mod.default;
const { parseListPage } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const card = (path, title, { city = 'Springfield', country = 'Exampleland', dept = 'Engineering', old = false } = {}) => `
<div class="card"><a draggable="false" href="${path}" class="text-decoration-none text-reset"><div class="card-body">
<h3>${title}</h3><div class="o_job_infos"><address><div itemscope="itemscope" itemtype="http://schema.org/PostalAddress">
${old ? `<span itemprop="streetAddress">${city}</span>` : `<span itemprop="addressLocality">${city}</span>, <span itemprop="addressCountry">${country}</span>`}
</div></address>
${dept ? `<div class="d-inline-flex"><i class="fa fa-sitemap fa-fw"></i><span class="fw-light">${dept}</span></div>` : ''}
</div></div></a></div>`;
const menu = (path) => `<li><a href="${path}" class="dropdown-item">menu link without card</a></li>`;
const page = (cards, next) => `<html><body><main><div id="wrap" class="o_website_hr_recruitment_jobs_list"><div class="oe_website_jobs">${cards.join('')}</div>${next ? `<ul class="pagination"><li><a class="page-link" href="/jobs/page/${next}">${next}</a></li></ul>` : ''}</div></main></body></html>`;

const entry = { name: 'ExampleCo', careers_url: 'https://exampleco.odoo.com/jobs' };
const U = 'https://exampleco.odoo.com/jobs';

check(odoo.id === 'odoo', 'id is "odoo"');

// ── detect: vendor hosts only ──
check(odoo.detect(entry)?.url === U, 'detect() claims <tenant>.odoo.com');
check(odoo.detect({ api: 'https://exampleco.odoo.com/' })?.url === U, 'detect() honours api and ignores the path');
for (const bad of [
  { careers_url: 'https://careers.exampleco.com/jobs' },
  { careers_url: 'https://exampleco.odoo.com.evil.example/jobs' },
  { careers_url: 'https://evil.example/exampleco.odoo.com/jobs' },
  { careers_url: 'https://odoo.com/jobs' },
  { careers_url: 'http://exampleco.odoo.com/jobs' },
  { careers_url: 'https://u:p@exampleco.odoo.com/jobs' },
  { api: 'https://a.odoo.com/', careers_url: 'https://b.odoo.com/' },
  { careers_url: 'junk' }, { careers_url: null }, { careers_url: 5 }, {}, null, undefined,
]) check(odoo.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── parser ──
{
  const { jobs, links } = parseListPage(page([
    menu('/jobs/test-engineer-28'),
    card('/jobs/test-engineer-28', 'Test Engineer &amp; Analyst'),
    card('/jobs/detail/legacy-role-7', 'Legacy Role', { city: '1 Example Street', old: true, dept: '' }),
    card('/jobs/no-title-9', '  '),
    card('/jobs/test-engineer-28?utm=x', 'Duplicate path'),
    menu('/jobs/country/spain-67'),
    menu('/jobs/page/2'),
    menu('/jobs/department/engineering'),
  ]), 'exampleco.odoo.com', 'ExampleCo');
  check(links === 3, 'only /jobs/<slug>-<id> and /jobs/detail/<slug>-<id> links count; filter and pager links do not');
  check(jobs.length === 2, 'a link repeated in a menu is merged with its card; a card without a title is dropped');
  const [a, b] = jobs;
  check(a.title === 'Test Engineer & Analyst' && a.url === `${U}/test-engineer-28` && a.company === 'ExampleCo', 'title decoded, absolute url on the board host, company');
  check(a.location === 'Springfield, Exampleland' && a.department === 'Engineering', 'place from the schema.org address, department from the sitemap line');
  check(b.url === 'https://exampleco.odoo.com/jobs/detail/legacy-role-7' && b.location === '1 Example Street' && !('department' in b), 'older markup: detail path kept, street address as place, no department key');
  check(jobs.every((j) => !('postedAt' in j) && !('listingIdentity' in j)), 'no date or listingIdentity invented');
}

// a menu link before an unrelated heading does not take that heading as its title
{
  const { jobs } = parseListPage(page([
    '<li><a href="/jobs/menu-role-5" class="dropdown-item">menu</a></li><h3>Open positions</h3>',
    card('/jobs/menu-role-5', 'Real Title'),
  ]), 'exampleco.odoo.com', 'X');
  check(jobs.length === 1 && jobs[0].title === 'Real Title', 'a menu link followed by an unrelated <h3> does not become that title');
  check(parseListPage(page(['<li><a href="/jobs/menu-role-5">menu</a></li><h3>Open positions</h3>']), 'exampleco.odoo.com', 'X').jobs.length === 0, 'a link whose own card has no title yields no posting');
}
// an unclosed menu anchor (no </a> before the next posting link) is skipped, not given the next heading
{
  const { jobs } = parseListPage(page([
    '<li><a href="/jobs/menu-role-5" class="dropdown-item">menu<h3>Open positions</h3>',
    card('/jobs/menu-role-5', 'Real Title'),
  ]), 'exampleco.odoo.com', 'X');
  check(jobs.length === 1 && jobs[0].title === 'Real Title', 'an unclosed menu anchor does not lend an unrelated <h3> as the title');
  const { jobs: jobs2 } = parseListPage(page(['<a href="/jobs/up-role-9"><h3>Upper Role</h3></A>', '<a href="/jobs/second-role-10"><h3>Second</h3></a>']), 'exampleco.odoo.com', 'X');
  check(jobs2.length === 2, 'an upper-case closing tag still closes the card');
}
check(odoo.detect({ careers_url: 'https://exampleco.odoo.com:8443/jobs' })?.url === U, 'detect() resolves a tenant by hostname and drops the port');
// ── empty vs broken ──
check(parseListPage(page([]), 'exampleco.odoo.com', 'X').jobs.length === 0, 'a recruitment page with no postings is an empty board');
for (const [label, run, re] of [
  ['a page that is not an Odoo jobs page', () => parseListPage('<html><body>Hello</body></html>', 'h', 'X'), /not an Odoo recruitment page/],
  ['an empty body', () => parseListPage('', 'h', 'X'), /not an Odoo recruitment page/],
]) {
  let msg = '';
  try { run(); } catch (e) { msg = e.message; }
  check(re.test(msg), `${label} throws`);
}
{
  let msg = '';
  try { await odoo.fetch(entry, { fetchText: async () => page([card('/jobs/x-1', ' ')]), sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/markup changed/.test(msg), 'posting links with no parseable card throw (markup change, not an empty board)');
}
// an unclosed posting link is skipped as a card but still counts as a posting link
{
  const unclosed = page(['<a href="/jobs/engineer-1">']);
  const parsed = parseListPage(unclosed, 'exampleco.odoo.com', 'X');
  check(parsed.jobs.length === 0 && parsed.links === 1, 'a page whose only posting link is unclosed still counts that link');
  let msg = '';
  try { await odoo.fetch(entry, { fetchText: async () => unclosed, sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/markup changed/.test(msg), 'an unclosed posting link with no parseable card throws (markup change, not an empty board)');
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
  const pages = new Map([[U, page([card('/jobs/a-1', 'A'), card('/jobs/b-2', 'B')], 2)], [`${U}/page/2`, page([card('/jobs/c-3', 'C'), card('/jobs/a-1', 'A again')])]]);
  const jobs = await odoo.fetch(entry, makeCtx(pages, log));
  check(jobs.length === 3 && log.length === 2 && log[1].url === `${U}/page/2`, 'follows the pager link to /jobs/page/2 and de-duplicates by url');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
}
{
  const log = [];
  const jobs = await odoo.fetch(entry, makeCtx(new Map([[U, page([card('/jobs/a-1', 'A')])]]), log));
  check(jobs.length === 1 && log.length === 1, 'a page with no link to a next page is the whole board');
  log.length = 0;
  const repeat = page([card('/jobs/a-1', 'A')], 2);
  const again = await odoo.fetch(entry, makeCtx(new Map([[U, repeat], [`${U}/page/2`, repeat]]), log));
  check(again.length === 1 && log.length === 2, 'a page that adds nothing new ends the walk');
  log.length = 0;
  const skip = new Map([[U, page([card('/jobs/a-1', 'A')], 2)], [`${U}/page/2`, page([card('/jobs/a-1', 'A')], 3)], [`${U}/page/3`, page([card('/jobs/c-3', 'C')])]]);
  const three = await odoo.fetch(entry, makeCtx(skip, log));
  // Odoo's pager is the proof of progress: a page repeating earlier postings
  // that still links onward is followed (PRRT_kwDOR50T8s7FbTDo).
  check(three.length === 2 && log.length === 3 && !three.truncated, 'a duplicate-only page that links onward is followed to the next page (the pager is the proof)');
}
{
  const log = [];
  const endless = {
    fetchText: async (url) => { log.push(url); const n = Number(/\/page\/(\d+)/.exec(url)?.[1] ?? 1); return page([card(`/jobs/job-${n}`.replace(/$/, `-${n}`), `Job ${n}`)], n + 1); },
    sleep: async () => {},
  };
  const err = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let three;
  try {
    three = await odoo.fetch({ ...entry, max_pages: 3 }, endless);
  } finally { console.error = err; }
  check(log.length === 3 && three.length === 3, 'entry max_pages stops the walk');
  check(boardTruncation(three)?.reason === 'entry-limit' && warned.some((m) => /max_pages/.test(m)), 'an entry max_pages is reported as an entry-limit partial read');
  log.length = 0;
  const probe = await odoo.fetch(entry, { ...endless, maxPages: 1 });
  check(log.length === 1 && probe.length === 1 && !boardTruncation(probe), 'ctx.maxPages: 1 issues exactly one list request and is not a truncation');
}
{
  // no page cap: a 450-page board (old default 30, hard cap 100) is read whole to its last page
  const log = [];
  const LAST = 450;
  const ctx = {
    fetchText: async (url) => { log.push(url); const n = Number(/\/page\/(\d+)/.exec(url)?.[1] ?? 1); return page([card(`/jobs/a-${n}`, `A ${n}`), card(`/jobs/b-${n}`, `B ${n}`)], n < LAST ? n + 1 : undefined); },
    sleep: async () => {},
  };
  const err = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let big;
  try { big = await odoo.fetch(entry, ctx); } finally { console.error = err; }
  check(big.length === 900 && new Set(big.map((j) => j.url)).size === 900 && log.length === LAST && warned.length === 0 && !boardTruncation(big), 'a 450-page board (900 postings) is read whole, ending on the page with no link onward');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const errLog = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let jobs;
  try {
    jobs = await odoo.fetch(entry, { fetchText: async (url) => { if (url.includes('/page/2')) throw boom; return page([card('/jobs/a-1', 'A')], 2); }, sleep: async () => {} });
  } finally { console.error = errLog; }
  check(jobs.length === 1 && boardTruncation(jobs)?.reason === 'fetch-error' && warned.some((m) => /partly read \(fetch-error/.test(m)), 'a failing later page keeps page 1, reported partly read (fetch-error)');
  let err;
  try { await odoo.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
}

// ── custom-domain (explicit provider): host validated before any request ──
{
  const log = [];
  const custom = { name: 'X', provider: 'odoo', careers_url: 'https://careers.exampleco.example.com/some/path?q=1' };
  const jobs = await odoo.fetch(custom, makeCtx(new Map([['https://careers.exampleco.example.com/jobs', page([card('/jobs/a-1', 'A')])]]), log));
  check(jobs.length === 1 && jobs[0].url === 'https://careers.exampleco.example.com/jobs/a-1' && log[0].url === 'https://careers.exampleco.example.com/jobs', 'a custom host is read from /jobs on that host; the entry path is discarded');
  check(odoo.detect(custom) === null, 'a custom host is never auto-claimed');
  for (const bad of ['http://careers.exampleco.example.com/', 'https://u:p@careers.exampleco.example.com/', 'https://careers.exampleco.example.com:8443/', 'https://10.0.0.1/', 'https://0x7f000001/', 'https://localhost/', 'https://jobs.corp.internal/', 'junk', undefined]) {
    let calls = 0;
    let msg = '';
    try { await odoo.fetch({ name: 'X', provider: 'odoo', careers_url: bad }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (e) { msg = e.message; }
    check(/public named https host/.test(msg) && calls === 0, `${JSON.stringify(bad)} throws before any request`);
  }
}
