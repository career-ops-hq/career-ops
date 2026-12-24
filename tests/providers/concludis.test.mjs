// tests/providers/concludis.test.mjs — provider-contract tests for concludis job boards
// (providers/concludis.mjs). Fixtures are modelled on a board measured on 2026-12-09
// (anonymised): `div[onclick="cJobboard.openJob('<url>')"]` rows with a `.stellenlink`
// title, 25 per page, a `page` select in the pager.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — concludis');

const mod = await import(pathToFileURL(join(ROOT, 'providers/concludis.mjs')).href);
const concludis = mod.default;
const { parseListPage } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const HOST = 'careers.exampleco.example.com';
const PATH = '/prj/lst/0123456789abcdef0123456789abcdef/List.htm';
const row = (id, title, host = HOST) => `<div onclick="cJobboard.openJob('https://${host}/prj/shw/h${id}_0/${id}/Job_${id}.htm?b=8&lang=de_DE');" id="line_${id}" class="line_0"><span class="headerlink stellenlink">${title}</span><span class="kurzb">teaser</span></div>`;
const pager = (n) => (n > 1 ? `<select size="1" NAME="page">${(n > 50 ? [1, n] : Array.from({ length: n }, (_, i) => i + 1)).map((v) => `<option value="${v}">${v}</option>`).join('')}</select>` : '');
const page = (rows, pages = 1) => `<html><script src="/assets/concludis.min.js"></script><script>cJobboard.init();</script><body><div class="stellen list">${rows.join('')}</div>${pager(pages)}</body></html>`;
const entry = { name: 'ExampleCo', provider: 'concludis', careers_url: `https://${HOST}${PATH}` };
const U = `https://${HOST}${PATH}`;

check(concludis.id === 'concludis', 'id is "concludis"');
check(concludis.detect === undefined, 'no detect(): branded hosts are reached with an explicit provider');

// ── parser ──
{
  const { jobs, rows, pages } = parseListPage(page([
    row(1, 'R&amp;D Engineer (m/w/d)'),
    row(2, 'Other host', 'evil.example'),
    row(3, '  '),
    row(1, 'Duplicate row is kept by the parser'),
    '<div onclick="cJobboard.openJob(\'http://careers.exampleco.example.com/prj/shw/x/4/J.htm\');"><span class="stellenlink">Plain http</span></div>',
  ], 3), HOST, 'ExampleCo');
  check(rows === 5 && pages === 3 && mod.parseListPage(page([row(1, 'A')]), HOST, 'X').links.length === 1, 'counts the rows and reads the page count from the pager select');
  check(jobs.length === 2 && jobs[0].title === 'R&D Engineer (m/w/d)', 'title entity decoded; off-host, blank-title and non-https rows are dropped');
  check(jobs[0].url === `https://${HOST}/prj/shw/h1_0/1/Job_1.htm?b=8&lang=de_DE` && jobs[0].company === 'ExampleCo' && jobs[0].location === '', 'absolute url on the board host, company, no place invented');
  check(jobs.every((j) => !('postedAt' in j)), 'no date invented');
  check(parseListPage(page([row(1, 'A')]), HOST, 'X').pages === 1, 'no pager means one page');
}

// ── empty vs broken ──
check(parseListPage(page([]), HOST, 'X').jobs.length === 0, 'a marked page with no postings is an empty board');
{
  let msg = '';
  try { parseListPage('<html>Maintenance</html>', HOST, 'X'); } catch (e) { msg = e.message; }
  check(/not a concludis job board/.test(msg), 'a page without the cJobboard marker throws');
  msg = '';
  try { parseListPage('', HOST, 'X'); } catch (e) { msg = e.message; }
  check(/not a concludis job board/.test(msg), 'an empty body throws');
  msg = '';
  try { await concludis.fetch(entry, { fetchText: async () => '<script>cJobboard</script><div onclick="cJobboard.openJob(\'junk\')">x</div>', sleep: async () => {} }); } catch (e) { msg = e.message; }
  check(/markup changed/.test(msg), 'postings with no parseable row throw (markup change, not an empty board)');
}

// ── entry validation: before any request ──
for (const [label, e, re] of [
  ['an http url', { careers_url: `http://${HOST}${PATH}` }, /HTTPS/],
  ['credentials', { careers_url: `https://u:p@${HOST}${PATH}` }, /public named https host/],
  ['a port', { careers_url: `https://${HOST}:8443${PATH}` }, /public named https host/],
  ['an IP address', { careers_url: `https://10.0.0.1${PATH}` }, /public named https host/],
  ['a hex IP', { careers_url: `https://0x7f000001${PATH}` }, /public named https host/],
  ['localhost', { careers_url: `https://localhost${PATH}` }, /public named https host/],
  ['an internal name', { careers_url: `https://jobs.corp.internal${PATH}` }, /public named https host/],
  ['no board path', { careers_url: `https://${HOST}/` }, /list page/],
  ['a wrong-length board id', { careers_url: `https://${HOST}/prj/lst/abc/List.htm` }, /list page/],
  ['junk', { careers_url: 'not a url' }, /invalid careers_url/],
  ['nothing', {}, /invalid careers_url/],
]) {
  let calls = 0;
  let msg = '';
  try { await concludis.fetch({ name: 'X', ...e }, { fetchText: async () => { calls++; return ''; }, sleep: async () => {} }); } catch (err) { msg = err.message; }
  check(re.test(msg) && calls === 0, `${label} throws before any request`);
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
  const pages = new Map([[U, page([row(1, 'One'), row(2, 'Two')], 2)], [`${U}?page=2`, page([row(3, 'Three'), row(1, 'One again')], 2)]]);
  const jobs = await concludis.fetch({ ...entry, careers_url: `${U}?b=8&junk=1#x` }, makeCtx(pages, log));
  check(jobs.length === 3 && log.length === 2 && log[0].url === U && log[1].url === `${U}?page=2`, 'walks the pager pages, drops any query from the entry, de-duplicates by url');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
}
{
  const log = [];
  const pages = new Map([[U, page([row(1, 'One')], 3)], [`${U}?page=2`, page([row(1, 'One')], 3)], [`${U}?page=3`, page([row(3, 'Three')], 3)]]);
  const jobs = await concludis.fetch(entry, makeCtx(pages, log));
  check(jobs.length === 2 && log.length === 3 && !jobs.truncated, 'an overlapping page that re-lists only seen postings does not end the walk: the pager advertises page 3, and it is read');
}
// A refused redirect, as undici reports `redirect: 'error'` meeting a 3xx.
const refusedRedirect = () => Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') });
const E = `${U}?v=1&jsinclude=1`;
{
  const log = [];
  const ctx = makeCtx(new Map([[E, page([row(1, 'One'), row(2, 'Two')], 2)], [`${E}&page=2`, page([row(3, 'Three')], 2)]]), log);
  const plain = ctx.fetchText;
  ctx.fetchText = async (url, opts) => { if (url === U) { log.push({ url, opts }); throw refusedRedirect(); } return plain(url, opts); };
  const jobs = await concludis.fetch(entry, ctx);
  check(jobs.length === 3 && log.map((c) => c.url).join(' ') === `${U} ${E} ${E}&page=2`, 'a list page that redirects is read in its embed form, and so are the later pages');
  check(log.every((c) => c.opts.redirect === 'error'), "the embed requests pass redirect: 'error' too");
  check(jobs[0].url === `https://${HOST}/prj/shw/h1_0/1/Job_1.htm?b=8&lang=de_DE`, 'posting urls stay as the embed page lists them');
}
{
  const log = [];
  let err;
  try { await concludis.fetch(entry, { fetchText: async (url) => { log.push(url); throw refusedRedirect(); }, sleep: async () => {} }); } catch (e) { err = e; }
  check(err?.cause?.message === 'unexpected redirect' && log.length === 2, 'an embed page that redirects as well fails after one embed request');
}
{
  const log = [];
  const ctx = { fetchText: async (url) => { log.push(url); if (url.includes('page=2')) throw refusedRedirect(); return page([row(1, 'One')], 2); }, sleep: async () => {} };
  const jobs = await concludis.fetch(entry, ctx);
  check(jobs.length === 1 && jobs.truncated?.reason === 'fetch-error' && log.join(' ') === `${U} ${U}?page=2`, 'a redirect on a later page is not retried in the embed form: page 1 is kept, marked partial');
}
check(parseListPage(`<script>cJobboard.init();</script><select NAME="page">${Array.from({ length: 200000 }, (_, i) => `<option value="${i + 1}">`).join('')}</select>`, HOST, 'X').pages === 200000, 'a pager with 200000 options is read without spreading');
{
  const log = [];
  const jobs = await concludis.fetch(entry, makeCtx(new Map([[U, page([row(1, 'One')])]]), log));
  check(jobs.length === 1 && log.length === 1 && !jobs.truncated, 'a board with no pager is read in one request');
}
// ── Pagination ends only on proof (providers/_paginate.mjs): no page cap ──
{
  // A 5,000-posting board over 200 pages (the old default stopped at 20 pages = 500,
  // the hard ceiling at 100 pages = 2,500) is read whole and ends on the pager's last page.
  const TOTAL = 5000, PER = 25, PAGES = TOTAL / PER;
  const log = [];
  const big = {
    fetchText: async (url) => {
      log.push(url);
      const n = Number(new URL(url).searchParams.get('page') || 1);
      return page(Array.from({ length: PER }, (_, i) => row((n - 1) * PER + i + 1, `Job ${(n - 1) * PER + i + 1}`)), PAGES);
    },
    sleep: async () => {},
  };
  const err = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let whole, sampled, probe;
  try {
    whole = await concludis.fetch(entry, big);
    const wholeCalls = log.length;
    check(whole.length === TOTAL && new Set(whole.map((j) => j.url)).size === TOTAL && wholeCalls === PAGES && !boardTruncation(whole) && warned.length === 0,
      `a 5,000-posting board (200 pages) is read whole in 200 requests, unreported (got ${whole.length} jobs, ${wholeCalls} requests)`);
    log.length = 0;
    probe = await concludis.fetch(entry, { ...big, maxPages: 1 });
    check(log.length === 1 && probe.length === PER && !boardTruncation(probe) && warned.length === 0, 'ctx.maxPages: 1 issues exactly one list request, silently');
    log.length = 0;
    sampled = await concludis.fetch({ ...entry, max_pages: 3 }, big);
    check(log.length === 3 && sampled.length === 3 * PER && boardTruncation(sampled)?.reason === 'entry-limit' && warned.some((m) => /concludis: ExampleCo partly read \(entry-limit/.test(m)),
      'entry max_pages is an explicit sample, reported as a partial read (entry-limit)');
  } finally { console.error = err; }
}
{
  // A server that ignores ?page= re-serves page 1 on every page; the pager is
  // the source's own end, so the walk reads its advertised pages and stops on
  // the last one: bounded by the source, not by a count.
  const log = [];
  const jobs = await concludis.fetch(entry, { fetchText: async (url) => { log.push(url); return page([row(1, 'One')], 5); }, sleep: async () => {} });
  check(jobs.length === 1 && log.length === 5 && !jobs.truncated, 'a server ignoring ?page= ends on the pager\'s last page');
}
{
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const error = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let jobs;
  try {
    jobs = await concludis.fetch(entry, { fetchText: async (url) => { if (url.includes('page=2')) throw boom; return page([row(1, 'One')], 3); }, sleep: async () => {} });
  } finally { console.error = error; }
  check(jobs.length === 1 && boardTruncation(jobs)?.reason === 'fetch-error' && warned.some((m) => /partly read \(fetch-error/.test(m)), 'a failing later page keeps page 1 and is reported partial (fetch-error)');
  let err;
  try { await concludis.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
}
