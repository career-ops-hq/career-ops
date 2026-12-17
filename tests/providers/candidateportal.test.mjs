// tests/providers/candidateportal.test.mjs — providers/candidateportal.mjs (Higher CandidatePortal API).
//
// Run:  node --test tests/providers/candidateportal.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import candidateportal, { resolveTenant, parseVacancy, PAGE_SIZE } from '../../providers/candidateportal.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { ROOT } from '../helpers.mjs';

const API = 'https://api.uhigher.com/api/v1';
const LANDING = `${API}/companies/context/company_landing_page/acme`;
const guid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

const vacancy = (i, over = {}) => ({
  company: { id: 7, name: 'Acme Retail', companyDomain: 'acme', language: 'en' },
  jobCategory: { name: { en: 'Sales', sv: 'Försäljning' }, id: 3 },
  applicationDate: '31.12.2026',
  jobLocation: { id: 9, name: { sv: 'Mölndal (Västra Götalands)' } },
  guid: guid(i),
  id: 100 + i,
  jobTitle: `Sales assistant ${i}`,
  jobDescription: 'Plain text',
  jobDescriptionTemplate: '<p>Sell &amp; advise</p>',
  ...over,
});
const landing = (id = 7) => ({ data: [{ id, guid: 'x', name: 'Acme Retail' }] });

function makeCtx({ first = landing(), pages = [{ data: [vacancy(1)], total: 1 }] } = {}, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchJson(url, opts) {
      calls.push({ url, opts });
      if (url === LANDING) {
        if (first instanceof Error) throw first;
        return first;
      }
      const page = Number(new URL(url).searchParams.get('page'));
      const a = typeof pages === 'function' ? pages(page) : pages[page - 1];
      if (a instanceof Error) throw a;
      return a === undefined ? { data: [], total: 0 } : a;
    },
    async fetchText() { throw new Error('fetchText must not be called'); },
    ...extra,
  };
}

const entry = { name: 'Acme', careers_url: 'https://acme.uhigher.com/en/jobs' };
const full = (p) => ({ data: Array.from({ length: PAGE_SIZE }, (_, i) => vacancy(p * PAGE_SIZE + i)), total: 10 ** 6 });

test('id is "candidateportal"', () => {
  assert.equal(candidateportal.id, 'candidateportal');
});

test('detect() claims tenant hosts, rebuilt to the landing-page endpoint', () => {
  for (const careers_url of ['https://acme.uhigher.com/en/jobs', 'https://ACME.uhigher.com', 'https://acme.uhigher.com/sv/job-details?job=x#y', 'https://acme.uhigher.com:8443/']) {
    assert.deepEqual(candidateportal.detect({ name: 'Acme', careers_url }), { url: LANDING }, careers_url);
  }
  assert.deepEqual(candidateportal.detect({ name: 'Acme', api: 'https://acme.uhigher.com/x' }), { url: LANDING });
});

test('detect() returns null on junk, untrusted and vendor hosts, never throws', () => {
  for (const careers_url of [
    'http://acme.uhigher.com/', 'https://acme.uhigher.com.evil.example/', 'https://uhigher.com/', 'https://a.b.uhigher.com/', 'https://acme.uhigher.net/',
    'https://www.uhigher.com/', 'https://api.uhigher.com/', 'https://docs.uhigher.com/', 'https://wcs.uhigher.com/', 'https://higherjobs.uhigher.com/', 'https://global.uhigher.com/',
    'https://evil.example/acme.uhigher.com/', 'https://u:p@acme.uhigher.com/', 'not a url', '',
  ]) {
    assert.equal(candidateportal.detect({ name: 'Acme', careers_url }), null, careers_url);
  }
  for (const e of [{ name: 'Acme' }, { name: 'Acme', careers_url: null }, { name: 'Acme', careers_url: 9 }, null, undefined]) {
    assert.equal(candidateportal.detect(/** @type {any} */ (e)), null);
  }
  assert.equal(resolveTenant({ careers_url: 'https://acme.uhigher.com/x' }), 'acme');
});

test('an untrusted host throws before any request', async () => {
  const ctx = makeCtx();
  await assert.rejects(candidateportal.fetch({ name: 'Acme', careers_url: 'https://acme.uhigher.com.evil.example/' }, /** @type {any} */ (ctx)), /no <tenant>\.uhigher\.com/);
  assert.equal(ctx.calls.length, 0);
});

test('fetch() reads the landing page then the vacancies; every request refuses redirects', async () => {
  const ctx = makeCtx({ pages: [{ data: [vacancy(1), vacancy(2, { company: { language: 'xx', name: '' }, jobLocation: { name: { en: 'Gothenburg' } }, jobDescriptionTemplate: '' })], total: 2 }] });
  const jobs = await candidateportal.fetch(entry, /** @type {any} */ (ctx));
  assert.deepEqual(ctx.calls.map((c) => c.url), [LANDING, `${API}/jobs_and_alternative_jobs?company=7&publishOnHigher=1&status=active&limit=${PAGE_SIZE}&page=1`]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error', c.url);
  assert.deepEqual(jobs[0], {
    title: 'Sales assistant 1',
    url: `https://acme.uhigher.com/en/job-details?job=${guid(1)}`,
    company: 'Acme Retail',
    location: 'Mölndal (Västra Götalands)',
    description: 'Sell & advise',
    listingIdentity: { ats_provider: 'candidateportal', board_slug: 'acme', posting_id: guid(1) },
  });
  assert.equal(jobs[1].url, `https://acme.uhigher.com/sv/job-details?job=${guid(2)}`, 'an unknown language falls back to sv');
  assert.equal(jobs[1].company, 'Acme Retail', 'blank company name falls back to the landing page name');
  assert.equal(jobs[1].location, 'Gothenburg');
  assert.equal(jobs[1].description, 'Plain text');
  assert.equal('postedAt' in jobs[0], false, 'the application deadline is not a posting date');
});

test('an inactive tenant (403 "Company is not active") is an empty board, any other 403 throws; an unknown tenant (404) and other errors throw', async () => {
  const e403 = Object.assign(new Error('HTTP 403'), { status: 403, body: '{"errors":"Company is not active"}' });
  const ctx = makeCtx({ first: e403 });
  assert.deepEqual(await candidateportal.fetch(entry, /** @type {any} */ (ctx)), []);
  assert.equal(ctx.calls.length, 1);
  const waf = Object.assign(new Error('HTTP 403'), { status: 403, body: '<html>Access denied</html>' });
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: waf }))), (e) => e === waf);
  const cf = Object.assign(new Error('HTTP 403'), { status: 403, body: 'Company is not active', cfMitigated: 'challenge' });
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: cf }))), (e) => e === cf);
  const e404 = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: e404 }))), (e) => e === e404);
});

test('an empty data[] is an empty board; a wrong envelope throws naming what it got', async () => {
  assert.deepEqual(await candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: [{ data: [], total: 0 }] }))), []);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: { errors: 'x' } }))), /expected data\[\], got: \[errors\]/);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: { data: [] } }))), /no company id/);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: landing('7') }))), /no company id/);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: [{ errors: 'Internal server error' }] }))), /expected data\[\], got: \[errors\]/);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: ['oops'] }))), /got: \[string\]/);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: null }))), /got: \[object\]|got: \[null\]|expected data/);
});

test('rows without a title or usable guid are skipped; entities in the title are decoded', async () => {
  const jobs = await candidateportal.fetch(entry, /** @type {any} */ (makeCtx({
    pages: [{ data: [vacancy(1, { jobTitle: ' ' }), vacancy(2, { guid: null }), vacancy(3, { guid: ' x ' }), null, vacancy(4, { jobTitle: 'R&amp;D &#252;ber' }), vacancy(5, { guid: `${'\uD800'}bad` })], total: 6 }],
  })));
  assert.deepEqual(jobs.map((j) => j.title), ['R&D über']);
  assert.equal(parseVacancy(vacancy(6, { guid: 'a\u0001b' }), 'acme', 'Acme')?.listingIdentity, undefined);
});

test('listingIdentity: the same posting at a second URL is already seen', async () => {
  const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const [a, b] = await candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: [{ data: [vacancy(1), vacancy(2)], total: 2 }] })));
  const seen = new Set();
  markOfferSeen(a, seen);
  assert.ok(isOfferSeen({ ...a, url: 'https://careers.exampleco.example/jobs/sales-assistant-1' }, seen));
  assert.notEqual(listingIdentityToken(a), listingIdentityToken(b));
});

test('pagination starts at page 1; a short page ends the walk', async () => {
  const ctx = makeCtx({ pages: [full(0), { data: [vacancy(900)], total: 101 }] });
  const jobs = await candidateportal.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(jobs.length, PAGE_SIZE + 1);
  assert.deepEqual(ctx.calls.slice(1).map((c) => new URL(c.url).searchParams.get('page')), ['1', '2']);
  assert.equal(jobs.truncated, undefined);
});

// Pagination ends only on proof of the board's end (providers/_paginate.mjs):
// the old walk stopped at 20 pages (2,000) by default and 100 pages at most.
test('a 25,000-posting board (250 pages, past the old 100-page ceiling) is read whole', async () => {
  const TOTAL = 25_000;
  const ctx = makeCtx({ pages: (p) => ({ data: Array.from({ length: Math.max(0, Math.min(PAGE_SIZE, TOTAL - (p - 1) * PAGE_SIZE)) }, (_, i) => vacancy((p - 1) * PAGE_SIZE + i)), total: TOTAL }) });
  const errs = [];
  const err = console.error;
  console.error = (m) => errs.push(String(m));
  let jobs;
  try {
    jobs = await candidateportal.fetch(entry, /** @type {any} */ (ctx));
  } finally {
    console.error = err;
  }
  assert.equal(jobs.length, TOTAL);
  assert.equal(new Set(jobs.map((j) => j.url)).size, TOTAL);
  // 250 full pages, then the empty page 251 proves the end (an exact multiple costs one request).
  assert.equal(ctx.calls.length - 1, 251);
  assert.equal(boardTruncation(jobs), null);
  assert.equal(errs.length, 0);
});

test('a reported total is never an end rule: a board that overstates it still ends on its short page', async () => {
  const ctx = makeCtx({ pages: (p) => (p <= 3 ? full(p - 1) : { data: [vacancy(9999)], total: 10 ** 6 }) });
  const jobs = await candidateportal.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(jobs.length, 3 * PAGE_SIZE + 1);
  assert.equal(ctx.calls.length - 1, 4);
  assert.equal(boardTruncation(jobs), null);
});

test('entry max_pages is an explicit sample, reported as a partial read (entry-limit)', async () => {
  const errs = [];
  const err = console.error;
  console.error = (m) => errs.push(String(m));
  try {
    const ctx = makeCtx({ pages: (p) => full(p - 1) });
    const jobs = await candidateportal.fetch({ ...entry, max_pages: 3 }, /** @type {any} */ (ctx));
    assert.equal(ctx.calls.length - 1, 3);
    assert.equal(jobs.length, 3 * PAGE_SIZE);
    assert.equal(boardTruncation(jobs)?.reason, 'entry-limit');
    assert.ok(errs.some((m) => /candidateportal: Acme partly read \(entry-limit/.test(m)));
    const exact = makeCtx({ pages: [full(0), { data: [vacancy(1000)], total: 101 }] });
    const done = await candidateportal.fetch({ ...entry, max_pages: 2 }, /** @type {any} */ (exact));
    assert.equal(boardTruncation(done), null);
  } finally {
    console.error = err;
  }
});

test('a failed second page keeps page one, reported fetch-error, without the raise-max_pages warning', async () => {
  const lines = [];
  const err = console.error;
  console.error = (m) => lines.push(String(m));
  let jobs;
  try {
    const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
    jobs = await candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: (p) => (p === 1 ? full(0) : boom) })));
  } finally {
    console.error = err;
  }
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(boardTruncation(jobs)?.reason, 'fetch-error');
  assert.ok(!lines.some((l) => /max_pages/.test(l) && /remove|raise/.test(l)));
});

test('a re-served page whose dropped row has no guid ends the walk (stable progress key), PRRT_kwDOR50T8s7FbQDg', async () => {
  const page = full(0);
  page.data[PAGE_SIZE - 1] = { ...page.data[PAGE_SIZE - 1], guid: null };
  let calls = 0;
  const jobs = await candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: () => { calls++; return page; } })));
  assert.equal(calls, 2);
  assert.equal(jobs.length, PAGE_SIZE - 1);
});

test('probe: ctx.maxPages 1 reads one vacancy page, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx({ pages: (p) => full(p - 1) }, { maxPages: 1 });
  const jobs = await candidateportal.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(ctx.calls.length, 2);
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(jobs.truncated, undefined);
  const budget = new Error('probe budget');
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ first: budget }, { maxPages: 1 }))), (err) => err === budget);
  await assert.rejects(candidateportal.fetch(entry, /** @type {any} */ (makeCtx({ pages: () => budget }, { maxPages: 1 }))), (err) => err === budget);
});
