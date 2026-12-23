// tests/providers/verismo.test.mjs — providers/verismo.mjs (server-rendered /jobs table).
//
// Run:  node --test tests/providers/verismo.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import verismo, { resolveOrigin, parseVerismoList } from '../../providers/verismo.mjs';

const ORIGIN = 'https://acme.verismo.hr';

const row = (id, title, cells) => `<tr><td><a href="/jobs/ad/${id}">${title}</a></td>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const page = (rows) => `<html><head><link href="//static.verismohr.com/inter/inter.css"></head><body><div id="ctl00_cphContent_ucListAds_pnl">
<table class="table"><thead><tr><th>Title</th><th>Country</th><th>Place</th><th>Deadline</th></tr></thead>${rows.join('\n')}</table></body></html>`;

function makeCtx(body) {
  const calls = [];
  return {
    calls,
    async fetchText(url, opts) {
      calls.push({ url, opts });
      if (body instanceof Error) throw body;
      return body;
    },
    async fetchJson() { throw new Error('fetchJson must not be called'); },
  };
}

const entry = { name: 'Acme', careers_url: `${ORIGIN}/jobs` };

test('id is "verismo"', () => {
  assert.equal(verismo.id, 'verismo');
});

test('detect() claims tenant hosts, rebuilt to /jobs', () => {
  for (const careers_url of [`${ORIGIN}/jobs`, `${ORIGIN}`, 'https://ACME.verismo.hr/jobs/ad/abcd1234?x=1#y', `${ORIGIN}:8443/jobs`]) {
    assert.deepEqual(verismo.detect({ name: 'Acme', careers_url }), { url: `${ORIGIN}/jobs` }, careers_url);
  }
  assert.deepEqual(verismo.detect({ name: 'Acme', api: `${ORIGIN}/x` }), { url: `${ORIGIN}/jobs` });
});

test('detect() returns null on junk, untrusted and vendor hosts, never throws', () => {
  for (const careers_url of [
    'http://acme.verismo.hr/jobs', 'https://acme.verismo.hr.evil.example/jobs', 'https://verismo.hr/', 'https://a.b.verismo.hr/', 'https://acme.verismo.com/',
    'https://www.verismo.hr/', 'https://static.verismo.hr/', 'https://-acme.verismo.hr/', 'https://evil.example/acme.verismo.hr/', 'https://u:p@acme.verismo.hr/', 'not a url', '',
  ]) {
    assert.equal(verismo.detect({ name: 'Acme', careers_url }), null, careers_url);
  }
  for (const e of [{ name: 'Acme' }, { name: 'Acme', careers_url: null }, { name: 'Acme', careers_url: 3 }, null, undefined]) {
    assert.equal(verismo.detect(/** @type {any} */ (e)), null);
  }
  assert.equal(resolveOrigin({ careers_url: 'https://acme.verismo.hr/x' }), ORIGIN);
});

test('an untrusted host throws before any request', async () => {
  const ctx = makeCtx(page([]));
  await assert.rejects(verismo.fetch({ name: 'Acme', careers_url: 'https://acme.verismo.hr.evil.example/jobs' }, /** @type {any} */ (ctx)), /no <tenant>\.verismo\.hr/);
  assert.equal(ctx.calls.length, 0);
});

test('fetch() normalizes the table, one request with redirect: error', async () => {
  const ctx = makeCtx(page([
    row('aaaa1111', 'Site Manager &amp; Safety', ['Sweden', 'Gothenburg, Acme', '2026-12-20']),
    row('bbbb2222', 'Welder', ['Sweden', 'Region West', 'Stockholm', '2026-12-31']),
  ]));
  const jobs = await verismo.fetch(entry, /** @type {any} */ (ctx));
  assert.deepEqual(jobs, [
    { title: 'Site Manager & Safety', url: `${ORIGIN}/jobs/ad/aaaa1111`, company: 'Acme', location: 'Gothenburg, Acme, Sweden' },
    { title: 'Welder', url: `${ORIGIN}/jobs/ad/bbbb2222`, company: 'Acme', location: 'Stockholm, Region West, Sweden' },
  ]);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, `${ORIGIN}/jobs`);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal('postedAt' in jobs[0], false, 'the deadline is not a posting date');
});

test('duplicate ads and rows without a link or title are skipped', () => {
  const jobs = parseVerismoList(page([
    row('aaaa1111', 'One', ['Sweden']), row('aaaa1111', 'One again', ['Sweden']), row('cccc3333', '  ', []), '<tr><td>No link</td></tr>',
  ]), ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => j.title), ['One']);
});

test('a Verismo page without ads is an empty board; other pages and lost markup throw', async () => {
  assert.deepEqual(await verismo.fetch(entry, /** @type {any} */ (makeCtx(page([])))), []);
  for (const body of ['', '<html><body>Login</body></html>', undefined]) {
    await assert.rejects(verismo.fetch(entry, /** @type {any} */ (makeCtx(body))), /not a Verismo job list page/, String(body));
  }
  const lost = '<html>ucListAds <a href="/jobs/ad/aaaa1111">x</a> no table rows</html>';
  assert.throws(() => parseVerismoList(lost, ORIGIN, 'Acme'), /no job row could be parsed/);
  // Repeated calls give the same answer (no regex state is carried over).
  assert.throws(() => parseVerismoList(lost, ORIGIN, 'Acme'), /no job row could be parsed/);
});

test('a fetch error propagates unchanged (also while probing)', async () => {
  const err = Object.assign(new Error('HTTP 503'), { status: 503 });
  const ctx = { ...makeCtx(err), maxPages: 1 };
  await assert.rejects(verismo.fetch(entry, /** @type {any} */ (ctx)), (e) => e === err);
});

test('single-quoted ad hrefs are read, and count as posting links when no row parses', () => {
  const quoted = `<html><table class="ucListAds"><tr><td><a href='/jobs/ad/aaaa1111'>Quoted Role</a></td><td>Sweden</td></tr></table></html>`;
  assert.deepEqual(parseVerismoList(quoted, ORIGIN, 'Acme').map((j) => j.url), [`${ORIGIN}/jobs/ad/aaaa1111`]);
  const unparsed = `<html class="ucListAds"><div><a href='/jobs/ad/aaaa1111'>x</a></div></html>`;
  assert.throws(() => parseVerismoList(unparsed, ORIGIN, 'Acme'), /ad links found/);
});
