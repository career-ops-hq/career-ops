// tests/providers/yobber.test.mjs — providers/yobber.mjs (app bundle client config + PostgREST reads).
//
// Run:  node --test tests/providers/yobber.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import yobber, { resolveSlug, bundlePaths, clientConfigFromBundle, parseListing, PAGE_SIZE } from '../../providers/yobber.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { ROOT } from '../helpers.mjs';

const ORIGIN = 'https://nya.yobber.se';
const REF = 'abcdefghijklmnopqrst';
const API = `https://${REF}.supabase.co`;
const COMPANY_ID = '11111111-2222-4333-8444-555555555555';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: 'supabase', role })}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;
const ANON = jwt('anon');
const SERVICE = jwt('service_role');

const INDEX = '<html><head><script type="module" src="/assets/main-AbC123.js"></script><link rel="modulepreload" href="/assets/vendor-react-X1.js"></head></html>';
const BUNDLE = `var a="${API}",k="${ANON}";export{a,k}`;

function row(i, over = {}) {
  return {
    id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(i).padStart(12, '0')}`,
    title: `Cashier ${i}`,
    description: '<p>Work at the &amp; store</p>',
    location: null,
    municipality: 'Ostfold',
    city: 'Exampleby',
    profession: 'Retail',
    created_at: '2026-12-04T08:33:48.737907+00:00',
    ...over,
  };
}

/** ctx whose fetchText serves the index and bundles and whose fetchJson serves PostgREST; records calls. */
function makeCtx({ companies = [{ id: COMPANY_ID, name: 'Acme Stores AB', slug: 'acme-ab-1' }], pages = [[row(1)]], bundle = BUNDLE, index = INDEX, bundles = {} } = {}, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchText(url, opts) {
      calls.push({ url, opts, kind: 'text' });
      if (url === `${ORIGIN}/`) return index;
      const path = url.replace(ORIGIN, '');
      if (path in bundles) return bundles[path];
      if (path === '/assets/main-AbC123.js') return bundle;
      throw Object.assign(new Error('HTTP 404'), { status: 404 });
    },
    async fetchJson(url, opts) {
      calls.push({ url, opts, kind: 'json' });
      if (url.includes('/companies_public')) {
        if (companies instanceof Error) throw companies;
        return companies;
      }
      const offset = Number(new URL(url).searchParams.get('offset'));
      const answer = pages[offset / PAGE_SIZE];
      if (answer instanceof Error) throw answer;
      return answer ?? [];
    },
    ...extra,
  };
}

const entry = { name: 'Acme Stores', careers_url: `${ORIGIN}/acme-ab-1/jobs` };

test('id is "yobber"', () => {
  assert.equal(yobber.id, 'yobber');
});

test('detect() claims nya.yobber.se/<slug>, rebuilt to the board URL', () => {
  for (const careers_url of [
    `${ORIGIN}/acme-ab-1/jobs`, `${ORIGIN}/acme-ab-1`, `${ORIGIN}/ACME-ab-1/jobs/123?x=1#y`, 'https://NYA.yobber.se/acme-ab-1/', `${ORIGIN}:8443/acme-ab-1/jobs`,
  ]) {
    assert.deepEqual(yobber.detect({ name: 'Acme', careers_url }), { url: `${ORIGIN}/acme-ab-1/jobs` }, careers_url);
  }
  assert.deepEqual(yobber.detect({ name: 'Acme', api: `${ORIGIN}/acme-ab-1/jobs`, careers_url: 'https://acme.example/' }), { url: `${ORIGIN}/acme-ab-1/jobs` });
});

test('detect() returns null on junk, other hosts and app routes, never throws', () => {
  for (const careers_url of [
    'http://nya.yobber.se/acme-ab-1/jobs', 'https://nya.yobber.se.evil.example/acme-ab-1/jobs', 'https://yobber.se/acme-ab-1/jobs',
    'https://www.yobber.se/acme-ab-1/jobs', 'https://evil.example/nya.yobber.se/acme-ab-1', 'https://nya.yobber.se/', 'https://nya.yobber.se/jobs',
    'https://nya.yobber.se/employer/jobs', 'https://nya.yobber.se/assets/main.js', 'https://nya.yobber.se/-bad-/jobs', 'https://nya.yobber.se/a%20b/jobs',
    'https://user:pw@nya.yobber.se/acme-ab-1/jobs', 'not a url', '',
  ]) {
    assert.equal(yobber.detect({ name: 'Acme', careers_url }), null, careers_url);
  }
  for (const e of [{ name: 'Acme' }, { name: 'Acme', careers_url: null }, { name: 'Acme', careers_url: 5 }, null, undefined]) {
    assert.equal(yobber.detect(/** @type {any} */ (e)), null);
  }
  assert.equal(resolveSlug({ careers_url: `${ORIGIN}/acme-ab-1/x` }), 'acme-ab-1');
});

test('an untrusted host throws before any request', async () => {
  const ctx = makeCtx();
  await assert.rejects(yobber.fetch({ name: 'Acme', careers_url: 'https://nya.yobber.se.evil.example/acme-ab-1/jobs' }, /** @type {any} */ (ctx)), /no nya\.yobber\.se/);
  assert.equal(ctx.calls.length, 0);
});

test('bundlePaths lists only same-origin /assets scripts, the main module first', () => {
  const html = '<script src="/assets/vendor-A.js"></script><script src="/assets/main-B.js"></script><script src="https://evil.example/assets/x.js"></script><link href="/assets/../x.js"><script src="/other/y.js">';
  assert.deepEqual(bundlePaths(html), ['/assets/main-B.js', '/assets/vendor-A.js']);
  assert.deepEqual(bundlePaths(undefined), []);
});

test('clientConfigFromBundle takes only a *.supabase.co host and an anon-role key', () => {
  assert.deepEqual(clientConfigFromBundle(BUNDLE), { url: API, key: ANON });
  assert.deepEqual(clientConfigFromBundle(`"${SERVICE}" ${API} "${ANON}"`), { url: API, key: ANON }, 'a non-anon key is skipped');
  assert.equal(clientConfigFromBundle(`${API} "${SERVICE}"`), null);
  assert.equal(clientConfigFromBundle(`"${ANON}"`), null, 'no project host');
  assert.equal(clientConfigFromBundle(`https://${REF}.supabase.co.evil.example "${ANON}"`), null, 'a longer host is not the project host, even with a valid anon key');
  assert.equal(clientConfigFromBundle(`https://${REF}.supabase.coevil.example "${ANON}"`), null);
  assert.deepEqual(clientConfigFromBundle(`"https://${REF}.supabase.co/rest/v1" "${ANON}"`), { url: API, key: ANON }, 'a path after the host is fine');
  assert.equal(clientConfigFromBundle('"eyJhbGciOi.eyJub3Rqc29u.abcdefghijk" ' + API), null, 'a payload that is not JSON');
  assert.equal(clientConfigFromBundle(null), null);
});

test('fetch() reads index, bundle, company, listings; every request refuses redirects', async () => {
  const ctx = makeCtx({ pages: [[row(1), row(2, { city: null, location: 'Remote' })]] });
  const jobs = await yobber.fetch(entry, /** @type {any} */ (ctx));
  assert.deepEqual(ctx.calls.map((c) => c.url.replace(API, '<api>')), [
    `${ORIGIN}/`,
    `${ORIGIN}/assets/main-AbC123.js`,
    '<api>/rest/v1/companies_public?select=id,name,slug&slug=eq.acme-ab-1',
    `<api>/rest/v1/job_listings?select=id,title,description,location,municipality,city,profession,created_at&company_id=eq.${COMPANY_ID}&is_active=eq.true&status=eq.active&is_unlisted=eq.false&order=created_at.desc&limit=100&offset=0`,
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error', c.url);
  assert.equal(ctx.calls[2].opts.headers.apikey, ANON);
  assert.equal(ctx.calls[2].opts.headers.Authorization, `Bearer ${ANON}`);
  assert.deepEqual(jobs[0], {
    title: 'Cashier 1',
    url: `${ORIGIN}/acme-ab-1/jobs/aaaaaaaa-bbbb-4ccc-8ddd-000000000001`,
    company: 'Acme Stores AB',
    location: 'Exampleby',
    postedAt: Date.parse('2026-12-04T08:33:48.737907+00:00'),
    description: 'Work at the & store',
    listingIdentity: { ats_provider: 'yobber', board_slug: 'acme-ab-1', posting_id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001' },
  });
  assert.equal(jobs[1].location, 'Ostfold, Remote');
});

test('a company with no postings is an empty board; an unknown slug and a bad envelope throw', async () => {
  assert.deepEqual(await yobber.fetch(entry, /** @type {any} */ (makeCtx({ pages: [[]] }))), []);
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ companies: [] }))), (err) => /no company with slug acme-ab-1/.test(err.message) && err.status === 404);
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ companies: { message: 'x' } }))), /expected an array/);
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ companies: [{ id: 'not-a-uuid', name: 'X' }] }))), /no usable id/);
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ pages: [{ message: 'boom', code: '42' }] }))), /expected an array, got \[message, code\]/);
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ pages: ['oops'] }))), /expected an array, got string/);
});

test('a missing bundle or client config throws a descriptive error', async () => {
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ index: '<html></html>' }))), /no script bundle/);
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ bundle: 'console.log(1)', bundles: { '/assets/vendor-react-X1.js': 'console.log(2)' } }))), /client configuration not found/);
  const second = makeCtx({ bundle: 'nothing here', bundles: { '/assets/vendor-react-X1.js': BUNDLE } });
  assert.equal((await yobber.fetch(entry, /** @type {any} */ (second))).length, 1, 'the next bundle is tried');
});

test('rows without a title or usable id are skipped; entities in the title are decoded', async () => {
  const jobs = await yobber.fetch(entry, /** @type {any} */ (makeCtx({
    pages: [[row(1, { title: '  ' }), row(2, { id: null }), row(3, { id: ' padded ' }), null, row(4, { title: 'R&amp;D &#252;ber', created_at: 'later', description: null }), row(5, { created_at: '1970-01-01T00:00:00Z' })]],
  })));
  assert.deepEqual(jobs.map((j) => j.title), ['R&D über', 'Cashier 5']);
  assert.equal('postedAt' in jobs[0], false);
  assert.equal('description' in jobs[0], false);
  assert.equal(jobs[1].postedAt, 0);
});

test('listingIdentity: the same posting at a second URL is already seen', async () => {
  const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const [a, b] = await yobber.fetch(entry, /** @type {any} */ (makeCtx({ pages: [[row(1), row(2)]] })));
  const elsewhere = { ...a, url: 'https://careers.exampleco.example/roles/cashier-1' };
  const seen = new Set();
  markOfferSeen(a, seen);
  assert.ok(isOfferSeen(elsewhere, seen));
  assert.notEqual(listingIdentityToken(a), listingIdentityToken(b));
  assert.equal(parseListing(row(7, { id: 'bad\u0001id' }), 'acme-ab-1', 'Acme')?.listingIdentity, undefined);
});

test('pagination: full pages continue, a short page ends the walk; no page cap, an entry max_pages is a reported sample', async () => {
  const full = (page) => Array.from({ length: PAGE_SIZE }, (_, i) => row(page * PAGE_SIZE + i));
  const short = makeCtx({ pages: [full(0), [row(900)]] });
  assert.equal((await yobber.fetch(entry, /** @type {any} */ (short))).length, PAGE_SIZE + 1);
  assert.equal(short.calls.filter((c) => c.url.includes('/job_listings')).length, 2);

  const err = console.error;
  const warned = [];
  console.error = (m) => warned.push(String(m));
  try {
    // 5,000 postings + a short page: 51 pages, 5x the old 10-page default and past the old 50-page cap
    const big = [...Array.from({ length: 50 }, (_, p) => full(p)), [row(99_999)]];
    const dflt = makeCtx({ pages: big });
    const jobs = await yobber.fetch(entry, /** @type {any} */ (dflt));
    assert.equal(jobs.length, 5001);
    assert.equal(new Set(jobs.map((j) => j.url)).size, 5001);
    assert.equal(dflt.calls.filter((c) => c.url.includes('/job_listings')).length, 51);
    assert.equal(boardTruncation(jobs), null);
    assert.equal(warned.length, 0);

    // an exact multiple costs one extra (empty) request, and is whole
    const exact = makeCtx({ pages: [full(0), full(1), []] });
    const whole = await yobber.fetch(entry, /** @type {any} */ (exact));
    assert.equal(whole.length, 200);
    assert.equal(exact.calls.filter((c) => c.url.includes('/job_listings')).length, 3);
    assert.equal(boardTruncation(whole), null);

    // an entry max_pages is honoured and reported as entry-limit
    const sampled = makeCtx({ pages: big });
    const part = await yobber.fetch({ ...entry, max_pages: 2 }, /** @type {any} */ (sampled));
    assert.equal(part.length, 200);
    assert.equal(sampled.calls.filter((c) => c.url.includes('/job_listings')).length, 2);
    assert.equal(boardTruncation(part)?.reason, 'entry-limit');
    assert.ok(warned.some((m) => /max_pages/.test(m)));
  } finally {
    console.error = err;
  }
});

test('a failed second page keeps page one as a fetch-error partial read and does not claim the cap was hit', async () => {
  const warned = [];
  const warn = console.warn;
  const error = console.error;
  console.warn = (m) => warned.push(String(m));
  console.error = (m) => warned.push(String(m));
  let jobs;
  try {
    const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => row(i));
    jobs = await yobber.fetch(entry, /** @type {any} */ (makeCtx({ pages: [full, boom, boom, boom] })));
  } finally {
    console.warn = warn;
    console.error = error;
  }
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(boardTruncation(jobs)?.reason, 'fetch-error');
  assert.ok(warned.every((m) => !/max_pages/.test(m)), `no cap advice: ${JSON.stringify(warned)}`);
});

test('probe: ctx.maxPages 1 reads exactly one listings request, and a rejection propagates unwrapped', async () => {
  const full = Array.from({ length: PAGE_SIZE }, (_, i) => row(i));
  const ctx = makeCtx({ pages: [full, full] }, { maxPages: 1 });
  const jobs = await yobber.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(ctx.calls.filter((c) => c.url.includes('/job_listings')).length, 1);
  assert.equal(boardTruncation(jobs), null);

  const budget = new Error('probe budget');
  await assert.rejects(yobber.fetch(entry, /** @type {any} */ (makeCtx({ pages: [budget] }, { maxPages: 1 }))), (err) => err === budget);
});
