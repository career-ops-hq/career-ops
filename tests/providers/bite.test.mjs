import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import bite, { extractBiteKey, parseBitePage } from '../../providers/bite.mjs';

console.log('\nProvider — bite');

const DEF_URL = 'https://cs-assets.b-ite.com/acme/jobs-api/main.min.js';
const API_URL = 'https://jobs.b-ite.com/api/v1/postings/search';
const KEY = 'abcdef0123456789abcdef0123456789abcdef01';
const DEF_JS = `!function(){var t={locale:"de",key:"${KEY}",sort:{by:"title"},msg:{key:"no-job-posting-found-yet"}}}()`;
const entry = { name: 'Acme', api: DEF_URL };

const posting = (n, over = {}) => ({
  id: `id${n}`,
  title: `Role ${n} &amp; Co (m/w/d)`,
  url: `https://karriere.acme.example/jobposting/id${n}0`,
  locale: 'de',
  startsOn: '2026-11-11T00:00:00+00:00',
  address: { city: 'München', country: 'de' },
  employmentType: ['full_time'],
  ...over,
});
const answer = (rows, total = rows.length) => ({ jobPostings: rows, page: { offset: 0, total } });
const fullRows = (from) => Array.from({ length: 100 }, (_, i) => posting(from + i));

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

/** handler(body) answers each search POST; the definition script is served as text. */
function stubCtx(handler, def = DEF_JS) {
  const calls = { text: [], json: [] };
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => { calls.text.push({ url, opts }); return def; },
    fetchJson: async (url, opts) => {
      calls.json.push({ url, opts, body: JSON.parse(opts.body) });
      return handler(JSON.parse(opts.body), calls.json.length);
    },
  };
}

await check('id is bite', () => assert.equal(bite.id, 'bite'));

await check('detect claims a cs-assets listing-definition URL or an explicit bite: block', () => {
  assert.deepEqual(bite.detect(entry), { url: DEF_URL });
  assert.deepEqual(bite.detect({ careers_url: 'https://cs-assets.b-ite.com/acme/jobs-api/main.js' }), { url: DEF_URL });
  assert.deepEqual(bite.detect({ provider: 'bite', bite: { customer: 'acme', listing: 'main' } }), { url: DEF_URL });
});

await check('detect rejects other hosts, non-https, bad shapes and a bite: block without provider: bite', () => {
  for (const api of [
    'http://cs-assets.b-ite.com/acme/jobs-api/main.min.js',
    'https://cs-assets.b-ite.com.evil.example/acme/jobs-api/main.min.js',
    'https://evil.example/acme/jobs-api/main.min.js',
    'https://cs-assets.b-ite.com/acme/other/main.min.js',
    'https://cs-assets.b-ite.com/acme/jobs-api/',
    'https://u:p@cs-assets.b-ite.com/acme/jobs-api/main.min.js',
    'nope',
    '',
    null,
    4,
  ]) assert.equal(bite.detect({ name: 'A', api }), null, String(api));
  assert.equal(bite.detect({ bite: { customer: 'acme', listing: 'main' } }), null);
  assert.equal(bite.detect({ provider: 'bite', bite: { customer: '../x', listing: 'main' } }), null);
  assert.equal(bite.detect(null), null);
});

await check('the public key is read from the listing definition, not from message keys', () => {
  assert.equal(extractBiteKey(DEF_JS), KEY);
  assert.equal(extractBiteKey('var x={key:"no-job-posting"}'), null);
  assert.equal(extractBiteKey(''), null);
});

await check('fetch reads the definition, then POSTs the search with redirect:error on both requests', async () => {
  const ctx = stubCtx(() => answer([posting(1)]));
  const jobs = await bite.fetch(entry, ctx);
  assert.equal(ctx.calls.text.length, 1);
  assert.equal(ctx.calls.text[0].url, DEF_URL);
  assert.equal(ctx.calls.text[0].opts.redirect, 'error');
  assert.equal(ctx.calls.json.length, 1);
  const call = ctx.calls.json[0];
  assert.equal(call.url, API_URL);
  assert.equal(call.opts.method, 'POST');
  assert.equal(call.opts.redirect, 'error');
  assert.equal(call.opts.headers['content-type'], 'application/json;charset=utf-8');
  assert.deepEqual(call.body, { key: KEY, filter: {}, limit: 100, offset: 0 });
  const [j] = jobs;
  assert.equal(j.title, 'Role 1 &amp; Co (m/w/d)');
  assert.equal(j.url, 'https://karriere.acme.example/jobposting/id10');
  assert.equal(j.company, 'Acme');
  assert.equal(j.location, 'München, DE');
  assert.equal(j.postedAt, Date.parse('2026-11-11T00:00:00+00:00'));
  assert.equal(j.employmentType, 'full_time');
  assert.equal(j.language, 'de');
  assert.deepEqual(j.listingIdentity, { ats_provider: 'bite', board_slug: 'acme:main', posting_id: 'id1' });
});

await check('a missing url falls back to the platform page; rows without title or usable link are dropped', () => {
  const { jobs, rawCount } = parseBitePage(answer([
    posting(1, { url: undefined }),
    posting(2, { title: '' }),
    posting(3, { url: 'http://insecure.example/x' }),
    posting(4, { id: undefined, url: undefined }),
    posting(5, { startsOn: 'bad', activatedOn: null, createdOn: null, id: ' padded ' }),
    null,
  ]), { customer: 'acme', listing: 'main' }, 'Acme');
  assert.equal(rawCount, 6);
  assert.equal(jobs[0].url, 'https://jobs.b-ite.com/jobposting/id1');
  assert.equal(jobs.length, 3);
  const last = jobs[2];
  assert.equal('postedAt' in last, false);
  assert.equal('listingIdentity' in last, false, 'a padded id is not used');
});

await check('empty jobPostings[] is [] and any other envelope throws', async () => {
  assert.deepEqual(await bite.fetch(entry, stubCtx(() => answer([]))), []);
  for (const body of [{}, { jobPostings: null }, { jobPostings: {} }, { error: 'x' }, '', null, 3]) {
    await assert.rejects(() => bite.fetch(entry, stubCtx(() => body)), /bite: unexpected response/);
  }
});

await check('a definition without a key throws before the search', async () => {
  const ctx = stubCtx(() => answer([]), 'var x = 1;');
  await assert.rejects(() => bite.fetch(entry, ctx), /bite: no API key/);
  assert.equal(ctx.calls.json.length, 0);
});

await check('an untrusted host throws before any request', async () => {
  const ctx = stubCtx(() => answer([]));
  await assert.rejects(() => bite.fetch({ name: 'X', api: 'https://evil.example/a/jobs-api/b.js' }, ctx), /bite: cannot derive/);
  assert.equal(ctx.calls.text.length + ctx.calls.json.length, 0);
});

await check('pagination advances offset by 100 until a short page', async () => {
  const ctx = stubCtx((body) => (body.offset === 0 ? answer(fullRows(0), 130) : answer([posting(900)], 130)));
  const jobs = await bite.fetch(entry, ctx);
  assert.deepEqual(ctx.calls.json.map((c) => c.body.offset), [0, 100]);
  assert.equal(jobs.length, 101);
  assert.equal(jobs.truncated, undefined);
});

// Pagination ends only on proof (providers/_paginate.mjs). The old walk stopped
// at 10 pages by default (50 at most) and called the rest 'page-cap'.
const { boardTruncation } = await import('../../lib/board-truncation.mjs');
const quietErrors = async (fn) => {
  const err = console.error;
  const errs = [];
  console.error = (m) => errs.push(String(m));
  try { return [await fn(), errs]; } finally { console.error = err; }
};
const bigBoard = (n) => stubCtx((body) => answer(Array.from({ length: Math.max(0, Math.min(100, n - body.offset)) }, (_, i) => posting(body.offset + i)), n));

await check('a 15,050-posting listing (151 pages, 3x the old 50-page clamp) is read whole, ending on its short last page', async () => {
  const ctx = bigBoard(15_050);
  const [jobs, errs] = await quietErrors(() => bite.fetch(entry, ctx));
  assert.equal(jobs.length, 15_050);
  assert.equal(new Set(jobs.map((j) => j.url)).size, 15_050);
  assert.equal(ctx.calls.json.length, 151);
  assert.equal(boardTruncation(jobs), null);
  assert.equal(errs.length, 0);
});

await check('an entry max_pages is a reported partial read (entry-limit)', async () => {
  const ctx = bigBoard(15_050);
  const [jobs, errs] = await quietErrors(() => bite.fetch({ ...entry, max_pages: 2 }, ctx));
  assert.equal(ctx.calls.json.length, 2);
  assert.equal(jobs.length, 200);
  assert.equal(boardTruncation(jobs)?.reason, 'entry-limit');
  assert.equal(errs.length, 1);
  assert.match(errs[0], /Acme partly read \(entry-limit/);
});

await check('a search that ignores offset ends on the page of already-seen ids, reported partial while the total says more remain', async () => {
  const ctx = stubCtx(() => answer(fullRows(0), 999999));
  const [jobs] = await quietErrors(() => bite.fetch(entry, ctx));
  assert.equal(ctx.calls.json.length, 2);
  assert.equal(jobs.length, 100);
  assert.equal(boardTruncation(jobs)?.reason, 'repeated-page');
});

await check('a broken envelope on page two keeps page one and is reported malformed-page, never the end', async () => {
  const ctx = stubCtx((body) => (body.offset === 0 ? answer(fullRows(0)) : { error: 'x' }));
  const orig = console.error; console.error = () => {};
  let jobs;
  try { jobs = await bite.fetch(entry, ctx); } finally { console.error = orig; }
  assert.equal(jobs.length, 100);
  assert.equal(jobs.truncated?.reason, 'malformed-page');
});

await check('a re-served page of id-less postings ends the walk (stable progress keys), PRRT_kwDOR50T8s7FbQDR', async () => {
  const idless = fullRows(0).map(({ id, ...p }) => p);
  const ctx = stubCtx(() => answer(idless, 100000));
  const jobs = await bite.fetch(entry, ctx);
  assert.equal(ctx.calls.json.length, 2);
  assert.equal(jobs.length, 100);
});

await check('probe: ctx.maxPages issues one search, unmarked, and a rejection propagates unwrapped', async () => {
  const ctx = stubCtx(() => answer(fullRows(0)));
  ctx.maxPages = 1;
  const jobs = await bite.fetch(entry, ctx);
  assert.equal(ctx.calls.json.length, 1);
  assert.equal(jobs.truncated, undefined);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  const bad = stubCtx((body) => { if (body.offset === 0) return answer(fullRows(0)); throw boom; });
  bad.maxPages = 2;
  await assert.rejects(() => bite.fetch(entry, bad), (e) => e === boom);
});

await check('a failure on page two keeps page one and marks fetch-error (reported), with no entry-limit warning', async () => {
  const boom = Object.assign(new Error('gone'), { status: 404 });
  const ctx = stubCtx((body) => { if (body.offset === 0) return answer(fullRows(0)); throw boom; });
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  let jobs;
  let errs;
  try {
    [jobs, errs] = await quietErrors(() => bite.fetch(entry, ctx));
  } finally {
    console.warn = warn;
  }
  assert.equal(jobs.length, 100);
  assert.equal(jobs.truncated.reason, 'fetch-error');
  assert.ok(warned.some((m) => /stopped at page 2: gone/.test(m)));
  assert.ok(errs.some((m) => /Acme partly read \(fetch-error/.test(m)));
  assert.equal(errs.some((m) => /entry-limit/.test(m)), false);
  await assert.rejects(() => bite.fetch(entry, stubCtx(() => { throw boom; })), (e) => e === boom);
});
