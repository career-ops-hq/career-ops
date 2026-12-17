// tests/providers/onlyfy.test.mjs — provider-contract tests for onlyfy career
// sites (providers/onlyfy.mjs). The fixtures reproduce the shape measured on
// two boards on 2026-12-09 (anonymised): a Next.js page whose
// `self.__next_f.push([1,"..."])` chunks hold a `"jobsData":{data,meta}` object.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — onlyfy');

const mod = await import(pathToFileURL(join(ROOT, 'providers/onlyfy.mjs')).href);
const onlyfy = mod.default;
const { readJobsData, parseRows } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const row = (id, title, extra = {}) => ({
  createdAt: '2026-12-04T11:33:38+01:00',
  publishedAt: '2026-12-04T10:38:27+01:00',
  id,
  title,
  cityName: 'Springfield',
  positionTypeName: 'Full-time employee',
  jobAdUrl: `https://exampleco.onlyfy.jobs/job/tok${id}`,
  customFields: [],
  areApplicationsStopped: false,
  ...extra,
});
const meta = (page, totalPages, itemsPerPage = 2) => ({ totalItems: totalPages * itemsPerPage, currentPage: page, itemsPerPage, totalPages });
// A page: unrelated chunks, then the chunk with jobsData split in two pushes to
// prove the stream is joined before it is searched.
const page = (rows, m, { split = true } = {}) => {
  const stream = `5:["$","$L1",null,{"locale":"en","jobsData":${JSON.stringify({ data: rows, errors: [], meta: m })},"other":{"a":"}{"}]\n`;
  const cut = split ? Math.floor(stream.length / 2) : stream.length;
  return `<html><body><script>self.__next_f.push([1,"0:[\\"x\\"]"])</script>`
    + `<script>self.__next_f.push([1,${JSON.stringify(stream.slice(0, cut))}])</script>`
    + `<script>self.__next_f.push([1,${JSON.stringify(stream.slice(cut))}])</script></body></html>`;
};

const entry = { name: 'ExampleCo', careers_url: 'https://exampleco.onlyfy.jobs/en' };
const U = 'https://exampleco.onlyfy.jobs/en';

check(onlyfy.id === 'onlyfy', 'id is "onlyfy"');

// ── detect ──
check(onlyfy.detect(entry)?.url === U, 'detect() claims <tenant>.onlyfy.jobs');
check(onlyfy.detect({ careers_url: 'https://exampleco.onlyfy.jobs:444/en' })?.url === U, 'detect() resolves the tenant by hostname and drops the port');
check(onlyfy.detect({ api: 'https://exampleco.onlyfy.jobs/' })?.url === U, 'detect() honours api and ignores the path');
for (const bad of [
  { careers_url: 'https://exampleco.onlyfy.jobs.evil.example/en' },
  { careers_url: 'https://evil.example/exampleco.onlyfy.jobs' },
  { careers_url: 'https://onlyfy.jobs/en' },
  { careers_url: 'https://www.onlyfy.jobs/' },
  { careers_url: 'http://exampleco.onlyfy.jobs/en' },
  { careers_url: 'https://user@exampleco.onlyfy.jobs/en' },
  { careers_url: 'https://careers.exampleco.com/' },
  { api: 'https://a.onlyfy.jobs/', careers_url: 'https://b.onlyfy.jobs/' },
  { careers_url: 'junk' }, { careers_url: null }, { careers_url: 5 }, {}, null, undefined,
]) check(onlyfy.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── reading the stream ──
{
  const html = page([row(1, 'Engineer')], meta(1, 1));
  const { data, meta: m } = readJobsData(html);
  check(data.length === 1 && data[0].id === 1 && m.totalPages === 1, 'jobsData is read across chunk boundaries, ignoring braces inside strings');
  check(readJobsData(page([], meta(1, 1))).data.length === 0, 'an empty data array is an empty board');
}

// ── rows ──
{
  const jobs = parseRows([
    row(11, 'R&amp;D Engineer ', { cityName: 'M&uuml;nchen' }),
    row(12, 'No date', { publishedAt: 'not a date', positionTypeName: 'Work-study program' }),
    row(13, 'Elsewhere', { jobAdUrl: 'https://evil.example/job/x' }),
    row(14, 'Plain http', { jobAdUrl: 'http://exampleco.onlyfy.jobs/job/x' }),
    row(15, 'Credentials', { jobAdUrl: 'https://u:p@exampleco.onlyfy.jobs/job/x' }),
    row(16, '   '),
    row(17, 'No url', { jobAdUrl: undefined }),
    null, 'junk',
    row('x1', 'String id not numeric'),
  ], 'exampleco', 'ExampleCo');
  check(jobs.length === 3, 'rows without title, off-host, non-https or credentialed urls are dropped');
  const [a, b, c] = jobs;
  check(a.title === 'R&D Engineer' && a.location === 'München', 'title and city entities decoded, whitespace trimmed');
  check(a.url === 'https://exampleco.onlyfy.jobs/job/tok11' && a.company === 'ExampleCo' && a.employmentType === 'full_time', 'absolute url, company, employmentType from positionTypeName');
  check(a.postedAt === Date.parse('2026-12-04T10:38:27+01:00'), 'publishedAt -> postedAt');
  check(JSON.stringify(a.listingIdentity) === JSON.stringify({ ats_provider: 'onlyfy', board_slug: 'exampleco', posting_id: '11' }), 'listingIdentity is the payload id, as a string');
  check(!('postedAt' in b) && !('employmentType' in b), 'an unparseable date and an unknown position type leave their keys off');
  check(!('listingIdentity' in c), 'a non-numeric id carries no listingIdentity');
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
    [U, page([row(1, 'One'), row(2, 'Two')], meta(1, 2))],
    [`${U}?page=2`, page([row(3, 'Three'), row(1, 'One again')], meta(2, 2))],
    [`${U}?page=3`, page([], meta(3, 2))],
  ]);
  const jobs = await onlyfy.fetch(entry, makeCtx(pages, log));
  check(jobs.length === 3 && log.length === 3 && !boardTruncation(jobs), 'paginates past meta.totalPages to the empty page (a reported total is not an end) and de-duplicates by url');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
}
{
  // A short page ends the walk even if the source claims more pages.
  const log = [];
  const jobs = await onlyfy.fetch(entry, makeCtx(new Map([[U, page([row(1, 'One')], meta(1, 9))]]), log));
  check(jobs.length === 1 && log.length === 1 && !jobs.truncated, 'a short page ends the walk: complete, not truncated');
}
{
  // An entry max_pages is an explicit sample, reported as entry-limit.
  const log = [];
  const endless = {
    fetchText: async (url) => { log.push(url); const n = Number(new URL(url).searchParams.get('page') || 1); return page([row(n * 10, `A${n}`), row(n * 10 + 1, `B${n}`)], meta(n, 100000)); },
    sleep: async () => {},
  };
  const errFn = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let three;
  try {
    three = await onlyfy.fetch({ ...entry, max_pages: 3 }, endless);
  } finally { console.error = errFn; }
  check(log.length === 3 && three.length === 6, 'entry max_pages stops the walk');
  check(boardTruncation(three)?.reason === 'entry-limit' && warned.some((m) => /max_pages/.test(m)), 'an entry max_pages is reported as an entry-limit partial read');
  log.length = 0;
  const probe = await onlyfy.fetch(entry, { ...endless, maxPages: 1 });
  check(log.length === 1 && probe.length === 2 && !boardTruncation(probe), 'ctx.maxPages: 1 issues exactly one list request and is not a truncation');
}
{
  // No page cap: a 2,500-posting board at 4 per page (625 pages; old default 50, hard cap 200)
  // is read whole, ending on its short last page.
  const log = [];
  const PER = 4;
  const N = 2500 + 2;
  const ctx = {
    fetchText: async (url) => {
      log.push(url);
      const n = Number(new URL(url).searchParams.get('page') || 1);
      const rows = [];
      for (let i = (n - 1) * PER; i < Math.min(n * PER, N); i++) rows.push(row(i + 1, `R${i + 1}`));
      return page(rows, meta(n, 10, PER));
    },
    sleep: async () => {},
  };
  const errFn = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let big;
  try { big = await onlyfy.fetch(entry, ctx); } finally { console.error = errFn; }
  check(big.length === N && new Set(big.map((j) => j.url)).size === N && log.length === Math.ceil(N / PER) && warned.length === 0 && !boardTruncation(big), `a ${N}-posting board (${Math.ceil(N / PER)} pages) is read whole, ending on its short last page, though meta says 10 pages`);
}
{
  // Failure on page 2 keeps page 1, reported partly read (fetch-error).
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const errFn = console.error; const warned = []; console.error = (m) => warned.push(String(m));
  let partialJobs;
  try {
    partialJobs = await onlyfy.fetch(entry, { fetchText: async (url) => { if (url.includes('page=2')) throw boom; return page([row(1, 'One'), row(2, 'Two')], meta(1, 3)); }, sleep: async () => {} });
  } finally { console.error = errFn; }
  check(partialJobs.length === 2 && boardTruncation(partialJobs)?.reason === 'fetch-error' && warned.some((m) => /partly read \(fetch-error/.test(m)), 'a failing later page keeps page 1, reported partly read (fetch-error)');
  let err;
  try { await onlyfy.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a probe-time rejection propagates unwrapped');
}

{
  // Rows with a blank id are keyed by their ad url, so three full pages of
  // different blank-id ads are three pages of progress (PRRT_kwDOR50T8s7FbTDt).
  const log = [];
  const blank = (n) => [row('', `Role ${n}a`, { jobAdUrl: `https://exampleco.onlyfy.jobs/job/b${n}a` }), row('', `Role ${n}b`, { jobAdUrl: `https://exampleco.onlyfy.jobs/job/b${n}b` })];
  const ctx = { fetchText: async (url) => { log.push(url); const n = Number(/page=(\d+)/.exec(url)?.[1] ?? 1); return page(n <= 3 ? blank(n) : [], meta(n, 3)); }, sleep: async () => {} };
  const jobs = await onlyfy.fetch(entry, ctx);
  check(jobs.length === 6 && log.length === 4 && !boardTruncation(jobs), 'blank-id rows are keyed by their ad url: every full page of new ads is progress');
}

// ── empty vs broken ──
for (const [label, html] of [
  ['a body with no jobsData', '<html><body><script>self.__next_f.push([1,"0:[]"])</script></body></html>'],
  ['an empty body', ''],
  ['jobsData with data of the wrong type', `<script>self.__next_f.push([1,${JSON.stringify('"jobsData":{"data":{"a":1},"meta":{}}')}])</script>`],
  ['jobsData cut off mid-object', `<script>self.__next_f.push([1,${JSON.stringify('"jobsData":{"data":[{"id":1')}])</script>`],
]) {
  let msg = '';
  try { await onlyfy.fetch(entry, makeCtx(new Map([[U, html]]))); } catch (e) { msg = e.message; }
  check(/onlyfy: unexpected page/.test(msg), `${label} throws a descriptive error`);
}
{
  const jobs = await onlyfy.fetch(entry, makeCtx(new Map([[U, page([], meta(1, 1))]])));
  check(Array.isArray(jobs) && jobs.length === 0, 'a present-and-empty data array returns []');
}

// ── allowlist before fetch ──
{
  let calls = 0;
  const ctx = { fetchText: async () => { calls++; return ''; }, sleep: async () => {} };
  let msg = '';
  try { await onlyfy.fetch({ name: 'X', careers_url: 'https://evil.example/en' }, ctx); } catch (e) { msg = e.message; }
  check(/expected an https <tenant>\.onlyfy\.jobs/.test(msg) && calls === 0, 'an off-vendor host throws before any request');
}
