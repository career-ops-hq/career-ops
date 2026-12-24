import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import taleobe, { parseTaleoBePage } from '../../providers/taleobe.mjs';

console.log('\nProvider — taleobe');

const BASE = 'https://acme.tbe.taleo.net/acme01/ats/careers/v2';
const BOARD = `${BASE}/searchResults?org=ACME&cws=7`;
const entry = { name: 'Acme', careers_url: BOARD };

/** One result row in the career center's markup. */
const row = (rid, title, place = 'BELGIUM') => `
<div class="oracletaleocwsv2-accordion"><div class="oracletaleocwsv2-accordion-head-info">
<h4 class="oracletaleocwsv2-head-title"><a href="${BASE}/viewRequisition?org=ACME&amp;cws=7&amp;rid=${rid}" class="viewJobLink">${title}</a></h4>
<div tabindex="0" ></div> <div tabindex="0" >${place}</div> </div>
<a href="${BASE}/viewRequisition?org=ACME&cws=7&rid=${rid}" class="btn fa-eye">Show</a></div>`;
const page = (rows, tail = '') => `<!DOCTYPE html><html><head><title>Careers</title></head><body><a href="/acme01/ats/careers/v2/searchResults?next">x</a>${rows.join('')}${tail}</body></html>`;
const rowsFrom = (from, n = 10) => Array.from({ length: n }, (_, i) => row(from + i, `Role ${from + i}`));

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

/** answer(url, n) gives the HTML of the n-th request; the first sets a session cookie. */
function stubCtx(answer) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchResponse: async (url, opts) => {
      calls.push({ url, opts });
      const headers = new Headers();
      if (calls.length === 1) headers.append('set-cookie', 'JSESSIONID=s1; Path=/; HttpOnly');
      return new Response(answer(url, calls.length), { status: 200, headers });
    },
  };
}

await check('id is taleobe', () => assert.equal(taleobe.id, 'taleobe'));

await check('detect claims *.tbe.taleo.net career-center links naming org and cws, and rebuilds the URL', () => {
  assert.deepEqual(taleobe.detect(entry), { url: BOARD });
  assert.deepEqual(taleobe.detect({ careers_url: `${BASE}/viewRequisition?org=ACME&cws=7&rid=5` }), { url: BOARD });
  assert.deepEqual(taleobe.detect({ api: `${BASE}/searchResults?org=ACME&amp;cws=7` }), { url: BOARD });
});

await check('detect rejects other hosts, Enterprise Edition URLs, missing org/cws, non-https, malformed and non-string URLs', () => {
  for (const careers_url of [
    `http://acme.tbe.taleo.net/acme01/ats/careers/v2/searchResults?org=ACME&cws=7`,
    'https://acme.tbe.taleo.net.evil.example/acme01/ats/careers/v2/searchResults?org=ACME&cws=7',
    'https://evil.example/acme01/ats/careers/v2/searchResults?org=ACME&cws=7',
    'https://staticlde.tbe.taleo.net/acme01/ats/careers/v2/searchResults?org=ACME&cws=7',
    'https://acme.taleo.net/careersection/ex/jobsearch.ftl',
    'https://acme.tbe.taleo.net/acme01/ats/careers/requisition.jsp?org=ACME',
    `${BASE}/searchResults?org=ACME`,
    `${BASE}/searchResults?org=A%20B&cws=7`,
    `${BASE}/searchResults?org=ACME&cws=abc`,
    'https://u:p@acme.tbe.taleo.net/acme01/ats/careers/v2/searchResults?org=ACME&cws=7',
    'nope',
    '',
    null,
    8,
  ]) assert.equal(taleobe.detect({ name: 'A', careers_url }), null, String(careers_url));
  assert.equal(taleobe.detect(null), null);
});

await check('parseTaleoBePage reads title, place and a stable requisition URL; entities decoded', () => {
  const { jobs, rawCount } = parseTaleoBePage(page([row(11, 'R&amp;D Engineer (M/F)', 'LI&Egrave;GE'), row(12, '')]), { base: BASE, org: 'ACME', cws: '7' }, 'Acme');
  assert.equal(rawCount, 2);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'R&D Engineer (M/F)');
  assert.equal(jobs[0].location, 'LIÈGE');
  assert.equal(jobs[0].url, `${BASE}/viewRequisition?org=ACME&cws=7&rid=11`);
  assert.equal(jobs[0].company, 'Acme');
});

await check('requisition links present but no parseable row throws; a page with none is []', () => {
  const b = { base: BASE, org: 'ACME', cws: '7' };
  assert.throws(() => parseTaleoBePage(`<a href="${BASE}/viewRequisition?org=ACME&cws=7&rid=3" class="renamed">x</a>`, b, 'Acme'), /taleobe: /);
  assert.deepEqual(parseTaleoBePage('<html>No requisitions</html>', b, 'Acme'), { jobs: [], rawCount: 0, rids: [] });
});

await check('fetch carries the session cookie to page two, passes redirect:error and stops on a short page', async () => {
  const ctx = stubCtx((url, n) => (n === 1 ? page(rowsFrom(1000)) : page(rowsFrom(1010, 2))));
  const jobs = await taleobe.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[0].url, BOARD);
  assert.equal(ctx.calls[1].url, `${BASE}/searchResults?next&rowFrom=10&act=null&sortColumn=null&sortOrder=null`);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.equal(ctx.calls[1].opts.headers.cookie, 'JSESSIONID=s1');
  assert.equal(jobs.length, 12);
});

await check('a source that repeats its last page past the end: two repeated pages in a row end the walk, complete', async () => {
  const ctx = stubCtx(() => page(rowsFrom(1000)));
  const jobs = await taleobe.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 3);
  assert.equal(jobs.length, 10);
  assert.equal(jobs.truncated, undefined);
});

await check('one full page of already-seen rows does not hide the postings after it', async () => {
  const ctx = stubCtx((url, n) => (n === 3 ? page(rowsFrom(2000, 4)) : page(rowsFrom(1000))));
  const jobs = await taleobe.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 3);
  assert.equal(jobs.length, 14);
});

await check('two seen-only pages that are not copies of each other (overlap) do not end the walk', async () => {
  const a = rowsFrom(1000);
  const seq = [page(a), page([...a.slice(0, 5), ...a.slice(0, 5)]), page([...a.slice(5), ...a.slice(5)]), page(rowsFrom(2000, 4))];
  const ctx = stubCtx((url, n) => seq[n - 1]);
  const jobs = await taleobe.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 4);
  assert.equal(jobs.length, 14);
});

await check('the maintenance page and a non-Taleo page throw; a Taleo page with no rows is []', async () => {
  await assert.rejects(() => taleobe.fetch(entry, stubCtx(() => '<html><head><title>Come Back Soon | Taleo Business Edition</title></head></html>')), /maintenance/);
  await assert.rejects(() => taleobe.fetch(entry, stubCtx(() => '<html>hello</html>')), /did not answer a Taleo/);
  assert.deepEqual(await taleobe.fetch(entry, stubCtx(() => page([]))), []);
});

await check('a maintenance page on page two keeps page one and is reported malformed-page', async () => {
  const ctx = stubCtx((url, n) => (n === 1 ? page(rowsFrom(1000)) : '<html><head><title>Come Back Soon | Taleo Business Edition</title></head></html>'));
  const jobs = await taleobe.fetch(entry, ctx);
  assert.ok(jobs.length > 0);
  assert.equal(jobs.truncated?.reason, 'malformed-page');
});

await check('an untrusted host throws before any request', async () => {
  const ctx = stubCtx(() => page([]));
  await assert.rejects(() => taleobe.fetch({ name: 'X', careers_url: 'https://evil.example/a/ats/careers/v2/searchResults?org=A&cws=1' }, ctx), /taleobe: careers_url must be/);
  assert.equal(ctx.calls.length, 0);
});

// Pagination ends only on proof (providers/_paginate.mjs). The old walk stopped
// at 30 pages by default (200 at most) and called the rest 'page-cap'.
const { boardTruncation } = await import('../../lib/board-truncation.mjs');
const quietErrors = async (fn) => {
  const err = console.error;
  const errs = [];
  console.error = (m) => errs.push(String(m));
  try { return [await fn(), errs]; } finally { console.error = err; }
};
const bigBoard = (n) => stubCtx((url) => {
  const from = Number(url.match(/rowFrom=(\d+)/)?.[1] ?? 0);
  return page(rowsFrom(5000 + from, Math.max(0, Math.min(10, n - from))));
});

await check('a 6,005-posting board (601 pages, 3x the old 200-page clamp) is read whole, ending on its short last page', async () => {
  const ctx = bigBoard(6005);
  const [jobs, errs] = await quietErrors(() => taleobe.fetch(entry, ctx));
  assert.equal(jobs.length, 6005);
  assert.equal(new Set(jobs.map((j) => j.url)).size, 6005);
  assert.equal(ctx.calls.length, 601);
  assert.equal(boardTruncation(jobs), null);
  assert.equal(errs.length, 0);
});

await check('an entry max_pages is a reported partial read (entry-limit)', async () => {
  const ctx = bigBoard(6005);
  const [jobs, errs] = await quietErrors(() => taleobe.fetch({ ...entry, max_pages: 3 }, ctx));
  assert.equal(ctx.calls.length, 3);
  assert.equal(jobs.length, 30);
  assert.equal(boardTruncation(jobs)?.reason, 'entry-limit');
  assert.equal(errs.length, 1);
  assert.match(errs[0], /Acme partly read \(entry-limit/);
});

await check('probe: ctx.maxPages issues one request, unmarked, and a rejection propagates unwrapped', async () => {
  const ctx = stubCtx(() => page(rowsFrom(1000)));
  ctx.maxPages = 1;
  const jobs = await taleobe.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(jobs.truncated, undefined);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  const bad = { sleep: async () => {}, maxPages: 2, n: 0, fetchResponse: async () => { if (bad.n++ === 0) return new Response(page(rowsFrom(1))); throw boom; } };
  await assert.rejects(() => taleobe.fetch(entry, bad), (e) => e === boom);
});

await check('a failure on page two keeps page one and marks fetch-error (reported), with no entry-limit warning', async () => {
  const boom = Object.assign(new Error('gone'), { status: 404 });
  const ctx = { sleep: async () => {}, n: 0, fetchResponse: async () => { if (ctx.n++ === 0) return new Response(page(rowsFrom(1))); throw boom; } };
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  let jobs;
  let errs;
  try {
    [jobs, errs] = await quietErrors(() => taleobe.fetch(entry, ctx));
  } finally {
    console.warn = warn;
  }
  assert.equal(jobs.length, 10);
  assert.equal(jobs.truncated.reason, 'fetch-error');
  assert.ok(warned.some((m) => /stopped at page 2: gone/.test(m)));
  assert.ok(errs.some((m) => /Acme partly read \(fetch-error/.test(m)));
  assert.equal(errs.some((m) => /entry-limit/.test(m)), false);
});

await check('full pages of title-less rows with different requisition ids are not read as repeats: the walk reaches the postings after them', async () => {
  const untitled = (from) => page(Array.from({ length: 10 }, (_, i) => row(from + i, '')));
  const seq = [page(rowsFrom(1000)), untitled(3000), untitled(3010), untitled(3020), page(rowsFrom(4000, 3))];
  const ctx = stubCtx((url, n) => seq[n - 1]);
  const jobs = await taleobe.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 5);
  assert.equal(jobs.length, 13);
  assert.equal(jobs.truncated, undefined);
});
