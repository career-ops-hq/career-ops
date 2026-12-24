// tests/providers/recman.test.mjs — providers/recman.mjs (sitemap ids + posting-page JSON-LD).
//
// Run:  node --test tests/providers/recman.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import recman, { resolveOrigin, parseSitemapIds, parsePosting } from '../../providers/recman.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { ROOT } from '../helpers.mjs';

const HOST = 'acme.recman.io';
const ORIGIN = `https://${HOST}`;

function sitemap(ids, extra = []) {
  const locs = [`${ORIGIN}/jobs`, `${ORIGIN}/`, `${ORIGIN}/login`, ...extra, ...ids.map((id) => `${ORIGIN}/job/${id}`)];
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs
    .map((l) => `<url><loc>${l}</loc><lastmod>2026-12-08</lastmod></url>`).join('')}</urlset>`;
}

function posting(id, over = {}) {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: `Welder ${id}`,
    description: '<h1>Welder</h1><p>Pipe welding &amp; fitting.</p>',
    datePosted: '2026-11-13',
    validThrough: '2027-04-30',
    employmentType: ['FULL_TIME'],
    hiringOrganization: { '@type': 'Organization', name: 'Acme AB' },
    jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Gilching', addressRegion: null, postalCode: '82205', addressCountry: 'DE' } },
    identifier: { '@type': 'PropertyValue', value: String(id) },
    ...over,
  };
  return `<html><head><script type="application/ld+json">\n${JSON.stringify(ld)}\n</script></head><body></body></html>`;
}

/** ctx answering the sitemap and posting pages from maps; records calls. */
function makeCtx({ map, pages = {} }, extra = {}) {
  const calls = [];
  return {
    calls,
    sleeps: [],
    sleep: async function (ms) { this.sleeps.push(ms); },
    async fetchText(url, opts) {
      calls.push({ url, opts });
      if (url === `${ORIGIN}/sitemap.xml`) {
        if (map instanceof Error) throw map;
        return map;
      }
      const id = url.match(/\/job\/(\d+)$/)?.[1];
      const answer = pages[id];
      if (answer instanceof Error) throw answer;
      if (answer === undefined) throw Object.assign(new Error('HTTP 404'), { status: 404 });
      return answer;
    },
    async fetchJson() { throw new Error('fetchJson must not be called'); },
    ...extra,
  };
}

const entry = { name: 'Acme', careers_url: `${ORIGIN}/jobs` };

test('id is "recman"', () => {
  assert.equal(recman.id, 'recman');
});

test('detect() claims tenant hosts on .io, .no and .page, rebuilt to the sitemap', () => {
  for (const [careers_url, host] of [
    ['https://acme.recman.io/jobs', 'acme.recman.io'],
    ['https://ACME.recman.io', 'acme.recman.io'],
    ['https://acme.recman.io/job/12345', 'acme.recman.io'],
    ['https://acme.recman.no/', 'acme.recman.no'],
    ['https://acme-co.recman.page/jobs?x=1#y', 'acme-co.recman.page'],
    ['https://acme.recman.io:8443/jobs', 'acme.recman.io'],
  ]) {
    assert.deepEqual(recman.detect({ name: 'Acme', careers_url }), { url: `https://${host}/sitemap.xml` }, careers_url);
  }
  assert.deepEqual(recman.detect({ name: 'Acme', api: 'https://acme.recman.io/x' }), { url: `${ORIGIN}/sitemap.xml` });
});

test('detect() returns null on junk, untrusted and vendor hosts, never throws', () => {
  for (const careers_url of [
    'http://acme.recman.io/', 'https://acme.recman.io.evil.example/', 'https://evilrecman.io/', 'https://recman.io/',
    'https://a.b.recman.io/', 'https://acme.recman.com/', 'https://evil.example/acme.recman.io/', 'https://-acme.recman.io/',
    'https://www.recman.io/', 'https://app.recman.io/', 'https://api.recman.io/', 'https://cdn.recman.io/', 'https://cp-analytics.recman.io/',
    'https://user:pw@acme.recman.io/', 'not a url', '',
  ]) {
    assert.equal(recman.detect({ name: 'Acme', careers_url }), null, careers_url);
  }
  for (const e of [{ name: 'Acme' }, { name: 'Acme', careers_url: null }, { name: 'Acme', careers_url: 7 }, null, undefined]) {
    assert.equal(recman.detect(/** @type {any} */ (e)), null);
  }
  assert.equal(resolveOrigin({ careers_url: 'https://acme.recman.io/x?y' })?.origin, ORIGIN);
});

test('an off-allowlist host throws before any request', async () => {
  const ctx = makeCtx({ map: sitemap([]) });
  await assert.rejects(recman.fetch({ name: 'Acme', careers_url: 'https://acme.recman.io.evil.example/' }, /** @type {any} */ (ctx)), /no <tenant>\.recman/);
  assert.equal(ctx.calls.length, 0);
});

test('parseSitemapIds keeps only this host\'s /job/<id> pages, newest id first, deduplicated', () => {
  const xml = sitemap(['101', '300', '101', '25'], [`https://other.recman.io/job/999`, `${ORIGIN}/job/abc`, `${ORIGIN}/job/7/apply`, 'http://acme.recman.io/job/55']);
  assert.deepEqual(parseSitemapIds(xml, HOST), ['300', '101', '25']);
});

test('fetch() reads the sitemap, then each posting page, with redirect: error everywhere', async () => {
  const ctx = makeCtx({ map: sitemap(['11', '12']), pages: { 11: posting(11), 12: posting(12, { title: 'R&amp;D Welder' }) } });
  const jobs = await recman.fetch(entry, /** @type {any} */ (ctx));
  assert.deepEqual(ctx.calls.map((c) => c.url), [`${ORIGIN}/sitemap.xml`, `${ORIGIN}/job/12`, `${ORIGIN}/job/11`]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error', c.url);
  assert.deepEqual(jobs[0], {
    title: 'R&D Welder',
    url: `${ORIGIN}/job/12`,
    company: 'Acme',
    location: 'Gilching, DE',
    postedAt: Date.parse('2026-11-13'),
    description: 'Welder Pipe welding & fitting.',
    employmentType: 'full_time',
    listingIdentity: { ats_provider: 'recman', board_slug: HOST, posting_id: '12' },
  });
  assert.equal(jobs[1].title, 'Welder 11');
  assert.equal(ctx.sleeps.length, 1, 'one pause between the two posting pages, none before the first');
  assert.equal(jobs.truncated, undefined);
});

test('a sitemap without postings is an empty board; a body that is no sitemap throws', async () => {
  assert.deepEqual(await recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap([]) }))), []);
  for (const body of ['', '<html><body>Login</body></html>', '{"jobs":[]}']) {
    await assert.rejects(recman.fetch(entry, /** @type {any} */ (makeCtx({ map: body }))), /expected an XML urlset/, JSON.stringify(body));
  }
});

test('rows without a JobPosting block, a title or valid JSON are skipped; dates are NaN-safe', async () => {
  const ctx = makeCtx({
    map: sitemap(['1', '2', '3', '4', '5']),
    pages: {
      1: '<html><body>no data</body></html>',
      2: posting(2, { title: '   ' }),
      3: '<script type="application/ld+json">{broken</script>',
      4: posting(4, { datePosted: 'soon', identifier: { value: '999' }, jobLocation: undefined }),
      5: posting(5, { datePosted: '1970-01-01' }),
    },
  });
  const jobs = await recman.fetch(entry, /** @type {any} */ (ctx));
  assert.deepEqual(jobs.map((j) => j.title), ['Welder 5', 'Welder 4']);
  assert.equal(jobs[0].postedAt, 0);
  assert.equal('postedAt' in jobs[1], false);
  assert.equal(jobs[1].location, '');
  assert.equal('listingIdentity' in jobs[1], false, 'a payload id that disagrees with the sitemap id gives no identity');
});

test('listingIdentity: same posting at a second URL is already seen; padded ids give none', async () => {
  const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const [row] = await recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['42']), pages: { 42: posting(42) } })));
  const elsewhere = { ...row, url: 'https://careers.exampleco.example/vacancy/42' };
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.ok(isOfferSeen(elsewhere, seen));
  const [other] = await recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['43']), pages: { 43: posting(43) } })));
  assert.notEqual(listingIdentityToken(other), listingIdentityToken(row));
  assert.equal(parsePosting(posting(9, { identifier: { value: ' 9' } }), ORIGIN, '9', 'Acme', HOST)?.listingIdentity, undefined);
});

test('postings 404/410 are skipped, other failures are counted, all-failed throws', async () => {
  const gone = Object.assign(new Error('HTTP 410'), { status: 410 });
  const boom = Object.assign(new Error('HTTP 500'), { status: 500 });
  const some = await recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['1', '2', '3']), pages: { 3: gone, 2: boom, 1: posting(1) } })));
  assert.deepEqual(some.map((j) => j.title), ['Welder 1']);
  assert.deepEqual(boardTruncation(some), { reason: 'fetch-error', source: 'truncated', fetched: 1, total: 3 });

  const stale = await recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['1', '2']), pages: { 2: gone, 1: posting(1) } })));
  assert.equal(stale.truncated, undefined, 'a closed posting still in the sitemap is not a failure');

  await assert.rejects(recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['1', '2']), pages: { 2: boom, 1: boom } }))), /none readable/);

  // 200 pages without a JobPosting payload are unreadable, not closed: all of them throw, a mix is partial.
  const bare = '<html><body>No structured data</body></html>';
  await assert.rejects(recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['1', '2']), pages: { 2: bare, 1: bare } }))), /none readable .*2 without a JobPosting payload/);
  const mixed = await recman.fetch(entry, /** @type {any} */ (makeCtx({ map: sitemap(['1', '2']), pages: { 2: bare, 1: posting(1) } })));
  assert.deepEqual(mixed.map((j) => j.title), ['Welder 1']);
  assert.deepEqual(boardTruncation(mixed), { reason: 'fetch-error', source: 'truncated', fetched: 1, total: 2 });
});

test('entry max_pages is an explicit sample: newest first, reported as a partial read (entry-limit)', async () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(100 + i));
  const pages = Object.fromEntries(ids.map((id) => [id, posting(id)]));
  const ctx = makeCtx({ map: sitemap(ids), pages });
  const err = console.error;
  const warns = [];
  console.error = (...a) => warns.push(a.join(' '));
  let jobs;
  try {
    jobs = await recman.fetch({ ...entry, max_pages: 3 }, /** @type {any} */ (ctx));
  } finally {
    console.error = err;
  }
  assert.deepEqual(jobs.map((j) => j.url.split('/').pop()), ['107', '106', '105']);
  assert.deepEqual(boardTruncation(jobs), { reason: 'entry-limit', source: 'truncated', fetched: 3, total: 8 });
  assert.equal(warns.length, 1);
  assert.match(warns[0], /partly read \(entry-limit/);
  assert.equal(ctx.calls.length, 4);
});

test('a sitemap of 1,500 postings (3x the old 500 ceiling) is read whole, with no count bound and no warning', async () => {
  // The old code read DEFAULT_MAX_PAGES = 50 (MAX_PAGES_CAP = 500) posting pages
  // and dropped the rest; the walk now ends only when the sitemap is exhausted.
  const ids = Array.from({ length: 1500 }, (_, i) => String(10000 + i));
  const pages = Object.fromEntries(ids.map((id) => [id, posting(id)]));
  const err = console.error;
  const warns = [];
  console.error = (...a) => warns.push(a.join(' '));
  try {
    const ctx = makeCtx({ map: sitemap(ids), pages });
    const jobs = await recman.fetch(entry, /** @type {any} */ (ctx));
    assert.equal(jobs.length, 1500);
    assert.equal(new Set(jobs.map((j) => j.url)).size, 1500);
    assert.equal(ctx.calls.length, 1501);
    assert.equal(boardTruncation(jobs), null);
    assert.equal(warns.length, 0);
    const junk = makeCtx({ map: sitemap(ids.slice(0, 120)), pages });
    const all = await recman.fetch({ ...entry, max_pages: 'many' }, /** @type {any} */ (junk));
    assert.equal(all.length, 120, 'a non-numeric max_pages is no limit');
  } finally {
    console.error = err;
  }
});

test('probe: ctx.maxPages 1 reads the sitemap and one posting page, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx({ map: sitemap(['1', '2', '3']), pages: { 1: posting(1), 2: posting(2), 3: posting(3) } }, { maxPages: 1 });
  const jobs = await recman.fetch(entry, /** @type {any} */ (ctx));
  assert.equal(jobs.length, 1);
  assert.equal(ctx.calls.length, 2);
  assert.equal(jobs.truncated, undefined, 'a probe cut-off is not a board truncation');

  const budget = new Error('probe budget');
  const failing = makeCtx({ map: sitemap(['1']), pages: { 1: budget } }, { maxPages: 1 });
  await assert.rejects(recman.fetch(entry, /** @type {any} */ (failing)), (err) => err === budget);
  const sitemapFails = makeCtx({ map: budget }, { maxPages: 1 });
  await assert.rejects(recman.fetch(entry, /** @type {any} */ (sitemapFails)), (err) => err === budget);
});

test('a posting page entity in the title is decoded', () => {
  const job = parsePosting(posting(5, { title: 'Test &amp; Quality &#252;ber' }), ORIGIN, '5', 'Acme', HOST);
  assert.equal(job?.title, 'Test & Quality über');
});

test('a failed posting inside a max_jobs sample is reported as fetch-error, not hidden behind the sample', async () => {
  const ids = Array.from({ length: 6 }, (_, i) => String(200 + i));
  const pages = Object.fromEntries(ids.map((id) => [id, posting(id)]));
  // Newest first: 205 fails with a 500 (no 404/410), 204 fills the one-posting sample.
  pages['205'] = Object.assign(new Error('HTTP 500'), { status: 500 });
  const ctx = makeCtx({ map: sitemap(ids), pages });
  const err = console.error;
  const warns = [];
  console.error = (...a) => warns.push(a.join(' '));
  let jobs;
  try {
    jobs = await recman.fetch({ ...entry, max_jobs: 1 }, /** @type {any} */ (ctx));
  } finally {
    console.error = err;
  }
  assert.deepEqual(jobs.map((j) => j.url.split('/').pop()), ['204']);
  assert.equal(boardTruncation(jobs)?.reason, 'fetch-error');
  assert.match(warns.join('\n'), /partly read \(fetch-error/);
});
