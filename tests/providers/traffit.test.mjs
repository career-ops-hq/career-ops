import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import traffit, { parseTraffitPage } from '../../providers/traffit.mjs';

console.log('\nProvider — traffit');

const HOST = 'acme.traffit.com';
const entry = { name: 'Acme', careers_url: `https://${HOST}/career/` };
const listUrl = (offset) => `https://${HOST}/public/an/list/?limit=100&offset=${offset}`;

const advert = (n, over = {}) => ({
  advertId: 1000 + n,
  nrRef: `REF/${n}`,
  url: `https://${HOST}/public/an/hash${n}?source=career_page`,
  validStart: 1795787067,
  title: `Engineer ${n} &amp; Co`,
  language: 'pl',
  job_location: { locality: 'Warszawa', region1: 'Mazowieckie', country: 'Polska' },
  description: '<p>Opis &amp; zakres</p>',
  ...over,
});
const page = (items, count = items.length) => ({ count, items });
const full = (from) => Array.from({ length: 100 }, (_, i) => advert(from + i));

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

function stubCtx(handler) {
  const calls = [];
  return {
    calls,
    sleeps: 0,
    sleep: async function (ms) { this.sleeps += ms; },
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return handler(url, opts, calls.length);
    },
  };
}

await check('id is traffit', () => assert.equal(traffit.id, 'traffit'));

await check('detect claims <board>.traffit.com and rejects everything else without throwing', () => {
  assert.deepEqual(traffit.detect(entry), { url: `https://${HOST}/public/an/list/` });
  assert.deepEqual(traffit.detect({ api: `https://${HOST}/public/an/list/` }), { url: `https://${HOST}/public/an/list/` });
  for (const careers_url of [
    `http://${HOST}/career/`,
    `https://${HOST}.evil.example/`,
    'https://evil-traffit.com/',
    'https://www.traffit.com/',
    'https://knowledge.traffit.com/en/articles/1',
    'https://traffit.com/',
    `https://u:p@${HOST}/`,
    'nope',
    '',
    null,
    3,
  ]) assert.equal(traffit.detect({ name: 'A', careers_url }), null, String(careers_url));
  assert.equal(traffit.detect(null), null);
});

await check('fetch normalizes adverts, decodes entities, passes redirect:error and a listingIdentity', async () => {
  const ctx = stubCtx(() => page([advert(1)]));
  const jobs = await traffit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, listUrl(0));
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  const [j] = jobs;
  assert.equal(j.title, 'Engineer 1 & Co');
  assert.equal(j.company, 'Acme');
  assert.equal(j.location, 'Warszawa, Mazowieckie, Polska');
  assert.equal(j.description, 'Opis & zakres');
  assert.equal(j.postedAt, 1795787067000);
  assert.equal(j.requisitionId, 'REF/1');
  assert.equal(j.language, 'pl');
  assert.deepEqual(j.listingIdentity, { ats_provider: 'traffit', board_slug: 'acme', posting_id: '1001' });
});

await check('a place may come from locations[]; an unusable advertId drops the identity only', () => {
  const { jobs } = parseTraffitPage(page([
    advert(1, { job_location: undefined, locations: [{ locality: 'Kraków', country: 'Polska' }, { locality: 'Kraków', country: 'Polska' }] }),
    advert(2, { advertId: null }),
  ]), HOST, 'Acme');
  assert.equal(jobs[0].location, 'Kraków, Polska');
  assert.equal('listingIdentity' in jobs[1], false);
  assert.equal(jobs.length, 2);
});

await check('rows without a title, or with a link off the board host, are dropped', () => {
  const { jobs, rawCount } = parseTraffitPage(page([
    advert(1, { title: '', name: '' }),
    advert(2, { url: 'https://other.example/x' }),
    advert(3, { url: 'http://acme.traffit.com/x' }),
    null,
    advert(4),
  ]), HOST, 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(rawCount, 5);
});

await check('empty items[] is [] and any other envelope throws', async () => {
  assert.deepEqual(await traffit.fetch(entry, stubCtx(() => page([]))), []);
  for (const body of [{}, { items: null }, { items: {} }, { count: 1 }, '', 'x', null, 5]) {
    await assert.rejects(() => traffit.fetch(entry, stubCtx(() => body)), /traffit: unexpected response/);
  }
});

await check('an untrusted host throws before any request', async () => {
  const ctx = stubCtx(() => page([]));
  await assert.rejects(() => traffit.fetch({ name: 'X', careers_url: 'https://evil.example/' }, ctx), /traffit: cannot derive/);
  assert.equal(ctx.calls.length, 0);
});

await check('pagination walks full pages until a short one, pacing between pages', async () => {
  const ctx = stubCtx((url) => (url.endsWith('offset=0') ? page(full(0), 120) : page([advert(500), advert(501)], 120)));
  const jobs = await traffit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[1].url, listUrl(100));
  assert.equal(jobs.length, 102);
  assert.equal(jobs.truncated, undefined);
  assert.ok(ctx.sleeps > 0);
});

await check('a board far past the old 20/100-page caps is read whole and ends on its short last page', async () => {
  const TOTAL = 5050;
  const ctx = stubCtx((url) => {
    const off = Number(new URL(url).searchParams.get('offset'));
    return page(Array.from({ length: Math.max(0, Math.min(100, TOTAL - off)) }, (_, i) => advert(off + i)), TOTAL);
  });
  const err = console.error;
  const warned = [];
  console.error = (m) => warned.push(String(m));
  let jobs;
  try {
    jobs = await traffit.fetch(entry, ctx);
  } finally {
    console.error = err;
  }
  assert.equal(jobs.length, TOTAL);
  assert.equal(new Set(jobs.map((j) => j.url)).size, TOTAL);
  assert.equal(ctx.calls.length, 51);
  assert.equal(jobs.truncated, undefined);
  assert.equal(warned.length, 0);
});

await check('an exact-multiple board ends on the empty page past it; a server ignoring offset ends on no new adverts', async () => {
  const exact = stubCtx((url) => {
    const off = Number(new URL(url).searchParams.get('offset'));
    return page(off < 300 ? full(off) : []);
  });
  assert.equal((await traffit.fetch(entry, exact)).length, 300);
  assert.equal(exact.calls.length, 4);
  const loop = stubCtx(() => page(full(0)));
  const jobs = await traffit.fetch(entry, loop);
  assert.equal(jobs.length, 100);
  assert.equal(loop.calls.length, 2);
  assert.equal(jobs.truncated, undefined);
});

await check('entry max_pages is an explicit sample, reported as a partial read (entry-limit)', async () => {
  const ctx = stubCtx((url) => page(full(Number(new URL(url).searchParams.get('offset'))), 999999));
  const err = console.error;
  const warned = [];
  console.error = (m) => warned.push(String(m));
  let jobs;
  try {
    jobs = await traffit.fetch({ ...entry, max_pages: 3 }, ctx);
  } finally {
    console.error = err;
  }
  assert.equal(ctx.calls.length, 3);
  assert.equal(jobs.length, 300);
  assert.equal(jobs.truncated.reason, 'entry-limit');
  assert.ok(warned.some((m) => /Acme partly read \(entry-limit/.test(m)));
});

await check('probe: ctx.maxPages stops at one request, unmarked, and a rejection propagates unwrapped', async () => {
  const ctx = stubCtx(() => page(full(0)));
  ctx.maxPages = 1;
  const jobs = await traffit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(jobs.truncated, undefined);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  const ctx2 = stubCtx((url) => { if (url.endsWith('offset=0')) return page(full(0)); throw boom; });
  ctx2.maxPages = 2;
  await assert.rejects(() => traffit.fetch(entry, ctx2), (e) => e === boom);
});

await check('a failure on page two keeps page one, marks fetch-error and does not warn "raise max_pages"', async () => {
  const boom = Object.assign(new Error('gone'), { status: 404 });
  const ctx = stubCtx((url) => { if (url.endsWith('offset=0')) return page(full(0)); throw boom; });
  const warn = console.warn;
  const err = console.error;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  console.error = (m) => warned.push(String(m));
  let jobs;
  try {
    jobs = await traffit.fetch(entry, ctx);
  } finally {
    console.warn = warn;
    console.error = err;
  }
  assert.equal(jobs.length, 100);
  assert.equal(jobs.truncated.reason, 'fetch-error');
  assert.equal(warned.some((m) => /raise max_pages/.test(m)), false);
});

await check('a row with no advert id or url cannot collide with a real advert id (PRRT_kwDOR50T8s7FbUoA)', async () => {
  // Page 1 carries advert 1100 among others; page 2 repeats 99 adverts and
  // adds one unidentifiable row. The old position fallback keyed that row as
  // "100", the same key as advertId 100, and the walk ended as no-new-ids.
  const p1 = Array.from({ length: 100 }, (_, i) => advert(i, { advertId: i === 0 ? 100 : 1000 + i }));
  const p2 = [{ title: 'no id, no url' }, ...p1.slice(1)];
  const ctx = stubCtx((url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    if (offset === 0) return page(p1);
    if (offset === 100) return page(p2);
    return page([advert(500)]);
  });
  const jobs = await traffit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 3, 'offset 200 must be requested');
  assert.ok(jobs.some((j) => /hash500/.test(j.url)));
});

await check('a failure on page one is thrown', async () => {
  const boom = Object.assign(new Error('gone'), { status: 404 });
  await assert.rejects(() => traffit.fetch(entry, stubCtx(() => { throw boom; })), (e) => e === boom);
});
