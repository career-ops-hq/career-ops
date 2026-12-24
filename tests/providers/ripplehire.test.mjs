// tests/providers/ripplehire.test.mjs — providers/ripplehire.mjs (candidatejobsearch POST).
//
// Run:  node --test tests/providers/ripplehire.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import ripplehire, { resolveBoard, parseItem, PAGE_SIZE } from '../../providers/ripplehire.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { ROOT } from '../helpers.mjs';

const TOKEN = 'AbCdEf0123456789';
const ORIGIN = 'https://acme.ripplehire.com';
const LINK = `${ORIGIN}/candidate/?token=${TOKEN}&source=CAREERSITE`;
const ENDPOINT = `${ORIGIN}/candidate/candidatejobsearch`;

const item = (i, over = {}) => ({ jobSeq: String(1000 + i), jobTitle: `Engineer ${i}`, jobLocation: 'Germany', locations: 'Munich - Bavaria - Germany', bussinessUnit: null, jobCode: `C${i}`, ...over });
const answer = (rows, over = {}) => ({ totalJobCount: rows.length, jobVoList: rows, errorStatus: 'success', ...over });

function makeCtx(pages, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchJson(url, opts) {
      calls.push({ url, opts, params: JSON.parse(new URLSearchParams(opts.body).get('careerSiteUrlParams')) });
      const a = typeof pages === 'function' ? pages(calls.length - 1) : pages[calls.length - 1];
      if (a instanceof Error) throw a;
      return a === undefined ? answer([]) : a;
    },
    async fetchText() { throw new Error('fetchText must not be called'); },
    ...extra,
  };
}

const entry = { name: 'Acme', careers_url: LINK };
const full = (p) => Array.from({ length: PAGE_SIZE }, (_, i) => item(p * PAGE_SIZE + i));

test('id is "ripplehire"', () => {
  assert.equal(ripplehire.id, 'ripplehire');
});

test('detect() claims a tenant career link that carries a token, rebuilt to the search endpoint', () => {
  for (const careers_url of [LINK, `https://ACME.ripplehire.com/candidate/?token=${TOKEN}`, `${ORIGIN}:8443/x?lang=en&token=${TOKEN}#detail/job/5`]) {
    assert.deepEqual(ripplehire.detect({ name: 'Acme', careers_url }), { url: ENDPOINT }, careers_url);
  }
  assert.deepEqual(ripplehire.detect({ name: 'Acme', api: LINK }), { url: ENDPOINT });
});

test('detect() returns null without a token and on junk or untrusted hosts, never throws', () => {
  for (const careers_url of [
    `${ORIGIN}/candidate/`, `${ORIGIN}/candidate/?token=short`, `${ORIGIN}/candidate/?token=${TOKEN}%0Ax`, `http://acme.ripplehire.com/candidate/?token=${TOKEN}`,
    `https://acme.ripplehire.com.evil.example/candidate/?token=${TOKEN}`, `https://ripplehire.com/?token=${TOKEN}`, `https://www.ripplehire.com/?token=${TOKEN}`,
    `https://a.b.ripplehire.com/?token=${TOKEN}`, `https://evil.example/acme.ripplehire.com/?token=${TOKEN}`, `https://u:p@acme.ripplehire.com/?token=${TOKEN}`, 'not a url', '',
  ]) {
    assert.equal(ripplehire.detect({ name: 'Acme', careers_url }), null, careers_url);
  }
  for (const e of [{ name: 'Acme' }, { name: 'Acme', careers_url: null }, { name: 'Acme', careers_url: 1 }, null, undefined]) {
    assert.equal(ripplehire.detect(/** @type {any} */ (e)), null);
  }
  assert.equal(resolveBoard({ careers_url: `${ORIGIN}/c?token=${TOKEN}&source=lowercase` })?.source, 'CAREERSITE');
  assert.equal(resolveBoard({ careers_url: `${ORIGIN}/c?token=${TOKEN}&source=EMPLOYEE_REFERRAL` })?.source, 'EMPLOYEE_REFERRAL');
});

test('an untrusted host throws before any request', async () => {
  const ctx = makeCtx([answer([])]);
  await assert.rejects(ripplehire.fetch({ name: 'Acme', careers_url: `https://acme.ripplehire.com.evil.example/c?token=${TOKEN}` }, /** @type {any} */ (ctx)), /no <tenant>\.ripplehire\.com/);
  assert.equal(ctx.calls.length, 0);
});

test('fetch() POSTs the form field, redirect: error, and normalizes rows', async () => {
  const ctx = makeCtx([answer([item(1), item(2, { locations: null, jobLocation: 'France' })])]);
  const jobs = await ripplehire.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(ctx.calls.length, 1);
  const [call] = ctx.calls;
  assert.equal(call.url, ENDPOINT);
  assert.equal(call.opts.method, 'POST');
  assert.equal(call.opts.redirect, 'error');
  assert.match(call.opts.headers['Content-Type'], /^application\/x-www-form-urlencoded/);
  assert.deepEqual(call.params, { page: 0, search: '*:*', token: TOKEN, source: 'CAREERSITE', pagesize: PAGE_SIZE });
  assert.deepEqual(jobs[0], {
    title: 'Engineer 1',
    url: `${ORIGIN}/candidate/?token=${TOKEN}&lang=en&source=CAREERSITE#detail/job/1001`,
    company: 'Acme',
    location: 'Munich - Bavaria - Germany',
    listingIdentity: { ats_provider: 'ripplehire', board_slug: 'acme', posting_id: '1001' },
  });
  assert.equal(jobs[1].location, 'France');
});

test('an empty jobVoList is an empty board; a wrong envelope or an error status throws', async () => {
  assert.deepEqual(await ripplehire.fetch(entry, /** @type {any} */ (makeCtx([answer([])]))), []);
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx([{}]))), /expected jobVoList\[\], got: \[\]/);
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx([{ errorStatus: 'success', jobList: [] }]))), /got: \[errorStatus, jobList\]/);
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx([{ jobVoList: {} }]))), /expected jobVoList\[\]/);
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx(['<html>']))), /got: \[string\]/);
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx([null]))), /got: \[object\]/);
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx([answer([item(1)], { errorStatus: 'invalid token' })]))), /ripplehire: invalid token/);
});

test('rows without a title or a usable id are skipped; the rest stands', async () => {
  const jobs = await ripplehire.fetch(entry, /** @type {any} */ (makeCtx([answer([item(1, { jobTitle: ' ' }), item(2, { jobSeq: null }), item(3, { jobSeq: ' 7 ' }), null, item(4), item(5, { jobSeq: 6 })])])));
  assert.deepEqual(jobs.map((j) => j.title), ['Engineer 4', 'Engineer 5']);
  assert.equal(parseItem(item(1, { jobSeq: 'a\u0001b' }), resolveBoard(entry), 'Acme')?.listingIdentity, undefined);
});

test('listingIdentity: the same posting at a second URL is already seen', async () => {
  const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const [a, b] = await ripplehire.fetch(entry, /** @type {any} */ (makeCtx([answer([item(1), item(2)])])));
  const seen = new Set();
  markOfferSeen(a, seen);
  assert.ok(isOfferSeen({ ...a, url: 'https://careers.exampleco.example/roles/1001' }, seen));
  assert.notEqual(listingIdentityToken(a), listingIdentityToken(b));
});

test('pagination: pages are 0-based, a short page ends the walk', async () => {
  const ctx = makeCtx([answer(full(0), { totalJobCount: 120 }), answer([item(900)], { totalJobCount: 120 })]);
  const jobs = await ripplehire.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(jobs.length, PAGE_SIZE + 1);
  assert.deepEqual(ctx.calls.map((c) => c.params.page), [0, 1]);
  assert.equal(jobs.truncated, undefined);
});

// Pagination ends only on proof (providers/_paginate.mjs). The old walk
// stopped at 40 pages by default (200 at most) and called the rest 'page-cap'.
test('a board bigger than the old 200-page clamp is read whole, ending on its short last page', async () => {
  const errs = [];
  const err = console.error;
  console.error = (m) => errs.push(m);
  try {
    const n = 30_000; // 600 pages: 3x the old MAX_PAGES_CAP, 15x the old default
    const big = makeCtx((p) => answer(Array.from({ length: Math.max(0, Math.min(PAGE_SIZE, n - p * PAGE_SIZE)) }, (_, i) => item(p * PAGE_SIZE + i)), { totalJobCount: n }));
    const jobs = await ripplehire.fetch(entry, /** @type {any} */ (big));
    assert.equal(jobs.length, n);
    assert.equal(new Set(jobs.map((j) => j.url)).size, n);
    assert.equal(big.calls.length, 601, 'an exact multiple costs one empty page');
    assert.equal(boardTruncation(jobs), null);
    assert.equal(errs.length, 0);
  } finally {
    console.error = err;
  }
});

test('an entry max_pages is a reported partial read (entry-limit)', async () => {
  const errs = [];
  const err = console.error;
  console.error = (m) => errs.push(m);
  try {
    const ctx = makeCtx((p) => answer(full(p), { totalJobCount: 10_000 }));
    const jobs = await ripplehire.fetch({ ...entry, max_pages: 2 }, /** @type {any} */ (ctx));
    assert.equal(ctx.calls.length, 2);
    assert.equal(jobs.length, 2 * PAGE_SIZE);
    assert.equal(boardTruncation(jobs)?.reason, 'entry-limit');
    assert.equal(errs.length, 1);
    assert.match(errs[0], /Acme partly read \(entry-limit/);
    const small = makeCtx([answer(full(0)), answer([item(1)])]);
    const done = await ripplehire.fetch({ ...entry, max_pages: 2 }, /** @type {any} */ (small));
    assert.equal(boardTruncation(done), null, 'a short last page inside the entry limit is a complete board');
  } finally {
    console.error = err;
  }
});

test('a page of ids already seen (server ignores page) ends the walk', async () => {
  const ctx = makeCtx(() => answer(full(0)));
  const jobs = await ripplehire.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(ctx.calls.length, 2);
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(boardTruncation(jobs), null);
});

test('a failed second page keeps the first page, reported partly read (fetch-error)', async () => {
  const warned = [];
  const err0 = console.error;
  console.error = (m) => warned.push(m);
  let jobs;
  try {
    const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
    jobs = await ripplehire.fetch(entry, /** @type {any} */ (makeCtx((n) => (n === 0 ? answer(full(0)) : boom))));
  } finally {
    console.error = err0;
  }
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(boardTruncation(jobs)?.reason, 'fetch-error');
  assert.equal(warned.length, 1);
});

test('a re-served full page with a row missing jobSeq still stops the walk, as a partial read (stable fallback key, not a page-position key)', async () => {
  const page = [...full(0).slice(0, PAGE_SIZE - 1), item(999, { jobSeq: null })];
  const ctx = makeCtx(() => answer(page));
  const jobs = await ripplehire.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(ctx.calls.length, 2);
  assert.equal(jobs.length, PAGE_SIZE - 1);
  assert.equal(boardTruncation(jobs)?.reason, 'repeated-page');
});

test('probe: ctx.maxPages 1 makes one request, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx([answer(full(0)), answer(full(1))], { maxPages: 1 });
  const jobs = await ripplehire.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(ctx.calls.length, 1);
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(jobs.truncated, undefined);
  const budget = new Error('probe budget');
  await assert.rejects(ripplehire.fetch(entry, /** @type {any} */ (makeCtx(() => budget, { maxPages: 1 }))), (err) => err === budget);
});

test('two postings on one board stay distinct through URL dedup (the #detail/job/<id> route is the identity)', async () => {
  const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const board = resolveBoard(entry);
  const a = parseItem(item(1), board, 'Acme');
  const b = parseItem(item(2), board, 'Acme');
  assert.match(a.url, /#detail\/job\/1001$/, 'the public posting URL is unchanged');
  const seen = new Set();
  markOfferSeen(a, seen);
  assert.equal(isOfferSeen(a, seen), true);
  assert.equal(isOfferSeen(b, seen), false, 'another posting of the same board is not seen');
});
