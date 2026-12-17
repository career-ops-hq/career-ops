// tests/providers/magneto.test.mjs: Magneto365 provider (providers/magneto.mjs).
// Offline only. The fixture reproduces the markup measured on
// www.magneto365.com/co/trabajos/buscar/tecnologia on 2026-10-23 (class names
// shortened); titles and companies are fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import provider, { buildPageUrl, parseCards, resolveListUrl } from '../../providers/magneto.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';

const BASE = 'https://www.magneto365.com/co/trabajos/buscar/tecnologia';

function card(id, { title = `Desarrollador Backend ${id}`, company = 'Acme S.A.S', location = 'Medellín' } = {}) {
  const href = `https://www.magneto365.com/co/empleos/desarrollador-backend-${id}`;
  return `<div class="mg_job_card_desktop_magneto-ui-card-jobs_container_13c81"><article class="mg_job_card_desktop_magneto-ui-card-jobs_13c81 "><div>`
    + `<h2 class="mg_job_card_desktop_magneto-ui-card-jobs_text_13c81"><a href="${href}" title="${title}" target="_blank" rel="noreferrer">${title}</a></h2>`
    + `<h3 class="mg_job_card_desktop_magneto-ui-card-jobs_text_13c81 ">${company} | Por obra o labor</h3>`
    + `<p class="mg_job_card_desktop_magneto-ui-card-jobs_text_13c81 ">$ 4.000.000, </p>`
    + `<p class="mg_job_card_desktop_magneto-ui-card-jobs_text_13c81 ">${location}</p>`
    + `</div></article></div>`;
}

// The listing page links its own category, search and pagination pages under
// /co/trabajos/..., and the detail-preview panel is an <article> too.
const NAV = `<nav><a href="https://www.magneto365.com/co/trabajos/empleos-por-ciudades">Empleos por ubicación</a>`
  + `<a href="https://www.magneto365.com/co/trabajos">/ trabajos</a>`
  + `<a href="https://www.magneto365.com/co/trabajos/buscar">/ buscar</a>`
  + `<a href="${BASE}?paginator[page]=2">2</a></nav>`;
const PREVIEW = `<article class="mg_job_details_magneto-ui-job-details"><a href="https://www.magneto365.com/co/empleos/desarrollador-backend-1">Expandir</a><p>Compartir en:</p></article>`;

function page(...cards) {
  return `<html><body>${NAV}<div class="results">${cards.join('')}</div>${PREVIEW}</body></html>`;
}

function makeCtx(pages, extra = {}) {
  const calls = [];
  return {
    calls,
    ctx: {
      sleep: async () => {},
      fetchText: async (url, opts) => {
        calls.push({ url, opts });
        const p = Number(new URL(url).searchParams.get('paginator[page]'));
        const body = pages[p];
        if (body instanceof Error) throw body;
        return body ?? '<html><body></body></html>';
      },
      ...extra,
    },
  };
}

test('id is magneto', () => {
  assert.equal(provider.id, 'magneto');
});

test('detect() claims magneto365.com over https only and never throws', () => {
  assert.deepEqual(provider.detect({ careers_url: BASE }), { url: BASE });
  for (const careers_url of [
    'https://evil.example/?u=magneto365.com',
    'https://www.magneto365.com.evil.example/co/',
    'https://notmagneto365.com/co/',
    'http://www.magneto365.com/co/trabajos/buscar/tecnologia',
    'https://www.magneto365.com@evil.example/co/',
    '::',
  ]) {
    assert.equal(provider.detect({ careers_url }), null, careers_url);
  }
  assert.equal(provider.detect({}), null);
  assert.equal(provider.detect(null), null);
  assert.equal(provider.detect({ careers_url: ['x'] }), null);
});

test('resolveListUrl drops port and credentials', () => {
  assert.equal(resolveListUrl('https://u:p@www.magneto365.com:8443/co/trabajos/buscar/tecnologia?q=1').href, 'https://www.magneto365.com/co/trabajos/buscar/tecnologia?q=1');
});

test('fetch() refuses a foreign host before any request', async () => {
  const { ctx, calls } = makeCtx({});
  await assert.rejects(provider.fetch({ name: 'X', provider: 'magneto', careers_url: 'https://evil.example/co/trabajos' }, ctx), /not a magneto365.com host/);
  assert.equal(calls.length, 0);
});

test('buildPageUrl uses the pager shape ?paginator[page]=N and replaces an existing one', () => {
  assert.equal(buildPageUrl(resolveListUrl(BASE), 2), `${BASE}?paginator[page]=2`);
  assert.equal(buildPageUrl(resolveListUrl(`${BASE}?orden=fecha&paginator[page]=7`), 3), `${BASE}?orden=fecha&paginator[page]=3`);
});

test('parses /trabajos/buscar/tecnologia: postings only, never the nav, search or preview links', async () => {
  const { ctx, calls } = makeCtx({ 1: page(card(1110175, { company: 'Job&amp;Talent Colombia' }), card(1108924, { title: 'Ingenier&#237;a de datos', location: 'Bogotá, D.C.' })) });
  const jobs = await provider.fetch({ name: 'Magneto365', careers_url: BASE }, ctx);
  assert.deepEqual(jobs, [
    {
      title: 'Desarrollador Backend 1110175',
      url: 'https://www.magneto365.com/co/empleos/desarrollador-backend-1110175',
      company: 'Job&Talent Colombia',
      location: 'Medellín',
    },
    {
      title: 'Ingeniería de datos',
      url: 'https://www.magneto365.com/co/empleos/desarrollador-backend-1108924',
      company: 'Acme S.A.S',
      location: 'Bogotá, D.C.',
    },
  ]);
  assert.equal(calls[0].url, `${BASE}?paginator[page]=1`);
  assert.ok(calls.every((c) => c.opts.redirect === 'error'), 'every request passes redirect: error');
  assert.ok(calls.every((c) => !('User-Agent' in (c.opts.headers || {}))), 'no provider-set User-Agent');
});

test('"Confidencial" and the board\'s own name become ?, never the entry name', () => {
  const cards = parseCards(page(card(1, { company: 'Confidencial' }), card(2, { company: 'Magneto empleos' }), card(3)), 'https://www.magneto365.com');
  assert.deepEqual(cards.map((c) => c.company), ['?', '?', 'Acme S.A.S']);
});

test('pagination stops on a page with no new ids; an entry max_pages is a reported sample', async () => {
  const p1 = page(card(1), card(2));
  const repeat = makeCtx({ 1: p1, 2: p1 });
  const repeated = await provider.fetch({ name: 'X', careers_url: BASE }, repeat.ctx);
  assert.equal(repeated.length, 2);
  assert.equal(repeated.truncated, undefined, 'a board that ran out of new ids is complete, so unmarked');
  assert.equal(repeat.calls.length, 2);

  const walk = makeCtx({ 1: page(card(1)), 2: page(card(2)), 3: page(card(3)) });
  const errors = [];
  const error = console.error;
  console.error = (msg) => errors.push(String(msg));
  try {
    const sampled = await provider.fetch({ name: 'X', careers_url: BASE, max_pages: 2 }, walk.ctx);
    assert.equal(sampled.length, 2);
    assert.equal(walk.calls.length, 2);
    assert.equal(boardTruncation(sampled)?.reason, 'entry-limit', 'an entry max_pages is reported partial, never silent');
    assert.equal(errors.filter((e) => /X partly read \(entry-limit/.test(e)).length, 1);
  } finally {
    console.error = error;
  }
});

test('empty search -> [], markup change -> throw', async () => {
  assert.deepEqual(await provider.fetch({ name: 'X', careers_url: BASE }, makeCtx({ 1: `<html><body>${NAV}</body></html>` }).ctx), []);
  const changed = `<html><body><div class="new-card"><a href="https://www.magneto365.com/co/empleos/analista-55">Analista</a></div></body></html>`;
  await assert.rejects(provider.fetch({ name: 'X', careers_url: BASE }, makeCtx({ 1: changed }).ctx), /markup change/);
});

test('a page-1 fetch error is thrown; a later one keeps the earlier pages', async () => {
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const { warn, error } = console;
  console.warn = () => {};
  console.error = () => {};
  try {
    await assert.rejects(provider.fetch({ name: 'X', careers_url: BASE }, makeCtx({ 1: boom }).ctx), /HTTP 503/);
    const jobs = await provider.fetch({ name: 'X', careers_url: BASE }, makeCtx({ 1: page(card(1)), 2: boom }).ctx);
    assert.equal(jobs.length, 1);
    // Partly read, so scan.mjs must log it partial, not reachable.
    assert.deepEqual(jobs.truncated, { fetched: 1, reason: 'fetch-error' });
  } finally {
    console.warn = warn;
    console.error = error;
  }
});

test('health probe: ctx.maxPages 1 makes exactly one request and propagates a rejection unwrapped', async () => {
  const probe = makeCtx({ 1: page(card(1)), 2: page(card(2)) }, { maxPages: 1 });
  const probed = await provider.fetch({ name: 'X', careers_url: BASE }, probe.ctx);
  assert.equal(probe.calls.length, 1);
  assert.equal(probed.truncated, undefined, 'a probe reads one page by design and stays unmarked');

  const sentinel = new Error('budget');
  const failing = makeCtx({ 1: sentinel }, { maxPages: 1 });
  await assert.rejects(provider.fetch({ name: 'X', careers_url: BASE }, failing.ctx), (err) => err === sentinel);
  assert.equal(failing.calls.length, 1);
});

test('no page or job cap: a 3,000-posting search (30x the old 100-job default, 6x its 500-job cap) is read whole', async () => {
  // The old walk stopped at 5 pages / 100 jobs by default (caps 20 pages / 500 jobs).
  const TOTAL = 3000;
  const full = (n) => page(...Array.from({ length: Math.max(0, Math.min(20, TOTAL - (n - 1) * 20)) }, (_, i) => card((n - 1) * 20 + i + 1)));
  const pages = Object.fromEntries(Array.from({ length: TOTAL / 20 }, (_, i) => [i + 1, full(i + 1)]));
  const errors = [];
  const { warn, error } = console;
  console.warn = (msg) => errors.push(String(msg));
  console.error = (msg) => errors.push(String(msg));
  try {
    const { ctx, calls } = makeCtx(pages);
    const jobs = await provider.fetch({ name: 'X', careers_url: BASE }, ctx);
    assert.equal(jobs.length, TOTAL);
    assert.equal(new Set(jobs.map((j) => j.url)).size, TOTAL);
    assert.equal(calls.length, TOTAL / 20 + 1, 'ends on the empty page past the last one');
    assert.equal(boardTruncation(jobs), null);
    assert.deepEqual(errors, []);

    // An entry max_jobs is an explicit sample: honoured, and reported partial.
    const sample = makeCtx(pages);
    const sampled = await provider.fetch({ name: 'X', careers_url: BASE, max_jobs: 50 }, sample.ctx);
    assert.equal(sampled.length, 50);
    assert.equal(boardTruncation(sampled)?.reason, 'entry-limit');

    // A probe on the same big search reads one page, silently.
    errors.length = 0;
    const probe = makeCtx(pages, { maxPages: 1 });
    const probed = await provider.fetch({ name: 'X', careers_url: BASE }, probe.ctx);
    assert.equal(probed.length, 20);
    assert.equal(probe.calls.length, 1);
    assert.equal(boardTruncation(probed), null);
    assert.deepEqual(errors, []);
  } finally {
    console.warn = warn;
    console.error = error;
  }
});

test('a later page of changed markup is a failed page, not the end; a page of titleless cards still advances', async () => {
  const { warn, error } = console;
  console.warn = () => {};
  console.error = () => {};
  try {
    const changed = `<html><body><div class="new-card"><a href="https://www.magneto365.com/co/empleos/analista-55">Analista</a></div></body></html>`;
    const jobs = await provider.fetch({ name: 'X', careers_url: BASE }, makeCtx({ 1: page(card(1)), 2: changed }).ctx);
    assert.equal(jobs.length, 1);
    assert.equal(jobs.truncated?.reason, 'malformed-page');
    // Page 2 holds only cards dropped for a blank title: it is not empty, so page 3 is read.
    const titleless = card(2).replace(/(<a\b[^>]*empleos[^>]*>)[\s\S]*?(<\/a>)/i, '$1$2');
    const walk = makeCtx({ 1: page(card(1)), 2: page(titleless), 3: page(card(3)) });
    const all = await provider.fetch({ name: 'X', careers_url: BASE }, walk.ctx);
    assert.deepEqual(all.map((j) => j.url).length, 2);
    assert.equal(walk.calls.length, 4);
    assert.equal(all.truncated, undefined);
  } finally {
    console.warn = warn;
    console.error = error;
  }
});
