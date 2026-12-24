// tests/providers/workstream.test.mjs — provider-contract tests for providers/workstream.mjs.
// The fixture reproduces the list markup of a Workstream career site (checked live 2026-12-09)
// with fictional names.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — workstream');

const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const HEX = 'abcd1234';
const BASE = `https://www.workstream.us/j/${HEX}/acme-cafe`;
const card = (n, title, place = 'springfield-1') => `<div class="position-card mb16px pointer" onclick="location.href='${BASE}/${place}/role-${n}-0000000${n % 10}?locale=en'"><div class="flex"><span><a class="no-underline b" href="${BASE}/${place}/role-${n}-0000000${n % 10}?locale=en">${title}</a></span></div><div class="position-address mute fz13px">1 Main St, Springfield, IL</div><div class="position-short-desc">teaser</div></div>`;
const page = (cards, total = 1) => `<html><head><title>Acme Cafe Careers and Jobs</title></head><body><script>var totalPages = ${total};</script>${cards.join('')}<a href="${BASE}/locations?locale=en">Locations</a></body></html>`;
const ENTRY = { name: 'ExampleCo', careers_url: BASE };
const quiet = async (fn) => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(String(m));
  try { return { value: await fn(), warnings }; } finally { console.warn = warn; }
};

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/workstream.mjs')).href);
  const p = mod.default;
  const { parseWorkstreamPage } = mod;

  check(p.id === 'workstream', 'workstream.id is "workstream"');

  check(p.detect({ careers_url: BASE })?.url === BASE, 'detect() claims /j/<hex>/<slug>');
  check(p.detect({ careers_url: `https://www.workstream.us/j/${HEX}` })?.url === `https://www.workstream.us/j/${HEX}`, 'detect() claims the bare /j/<hex> URL');
  check(p.detect({ api: `${BASE}/positions?page=2`, careers_url: 'https://example.com' })?.url === BASE, 'detect() honours api: and strips /positions');
  for (const [label, e] of [
    ['other host', { careers_url: `https://example.com/j/${HEX}/acme` }],
    ['suffix-spoofed host', { careers_url: `https://www.workstream.us.evil.example/j/${HEX}/acme` }],
    ['path-spoofed host', { careers_url: `https://evil.example/www.workstream.us/j/${HEX}/acme` }],
    ['marketing page', { careers_url: 'https://www.workstream.us/pricing' }],
    ['short id', { careers_url: 'https://www.workstream.us/j/abc/acme' }],
    ['non-hex id', { careers_url: 'https://www.workstream.us/j/zzzzzzzz/acme' }],
    ['non-https', { careers_url: `http://www.workstream.us/j/${HEX}/acme` }],
    ['malformed url', { careers_url: '::' }],
    ['null url', { careers_url: null }],
    ['number url', { careers_url: 7 }],
    ['missing entry', undefined],
  ]) check(p.detect(e) === null, `detect() returns null for ${label}`);

  // normalization, redirect:'error', entity decoding
  const calls = [];
  const jobs = await p.fetch(ENTRY, {
    sleep: async () => {},
    fetchText: async (url, opts) => { calls.push({ url, opts }); return page([card(1, 'Barista &amp; Cashier'), card(2, 'Cook', 'shelbyville-2'), card(1, 'Barista &amp; Cashier'), card(3, '')]); },
  });
  check(jobs.length === 2, `fetch keeps one row per posting with a title (got ${jobs.length})`);
  check(jobs[0].title === 'Barista & Cashier' && jobs[0].location === '1 Main St, Springfield, IL' && jobs[0].company === 'ExampleCo', 'row is normalized and the title entity decoded');
  check(jobs[0].url === `${BASE}/springfield-1/role-1-00000001` && !jobs[0].url.includes('?'), 'the posting url drops the locale query');
  // The fixture serves the same cards for every page, so page 2 repeats page 1
  // and ends the walk ('no-new-ids'); totalPages is never the end.
  check(calls.length === 2 && calls.every((c) => c.opts?.redirect === 'error') && calls[0].url === `${BASE}/positions` && calls[1].url === `${BASE}/positions?page=2`, 'requests /positions then ?page=2 with redirect: "error", ending on the repeated page');
  check(jobs.every((j) => j.listingIdentity === undefined && j.description === undefined), 'no listingIdentity (the id is only in the url) and no teaser description');

  // a bare /j/<hex> entry reads the slug from the 301 without following it
  {
    const asked = [];
    const redirecting = {
      sleep: async () => {},
      fetchText: async (url, opts) => {
        asked.push({ url, opts });
        if (url.endsWith(`/j/${HEX}/positions`)) {
          const e = new Error('HTTP 301');
          e.status = 301;
          e.location = `https://www.workstream.us/j/${HEX}/acme-cafe`;
          throw e;
        }
        return page([card(1, 'Cook')]);
      },
    };
    const r = await p.fetch({ name: 'X', careers_url: `https://www.workstream.us/j/${HEX}` }, redirecting);
    check(r.length === 1 && asked[0].opts.redirect === 'manual' && asked[1].opts.redirect === 'error' && asked[1].url === `${BASE}/positions`, 'the slug is read with redirect: "manual", the list with redirect: "error"');

    for (const [label, location] of [['an off-host Location', `https://evil.example/j/${HEX}/acme-cafe`], ['an off-board Location', 'https://www.workstream.us/elsewhere']]) {
      let n = 0;
      const evil = { sleep: async () => {}, fetchText: async (u) => { n++; const e = new Error('HTTP 301'); e.status = 301; e.location = location; throw e; } };
      let err = null;
      try { await p.fetch({ name: 'X', careers_url: `https://www.workstream.us/j/${HEX}` }, evil); } catch (e) { err = e; }
      check(err && n === 1, `${label} is rejected and never requested`);
    }
  }

  // the slug discovery is retried on a transient 503
  {
    let n = 0;
    const asked = [];
    const flaky = { sleep: async () => {}, fetchText: async (u, opts) => {
      asked.push(u);
      if (u.endsWith('/positions') && n++ === 0) { const e = new Error('HTTP 503'); e.status = 503; throw e; }
      if (u.endsWith('/positions') && opts?.redirect === 'manual') { const e = new Error('HTTP 301'); e.status = 301; e.location = `https://www.workstream.us/j/${HEX}/acme-cafe`; throw e; }
      return page([card(1, 'Barista')]);
    } };
    const r = await p.fetch({ name: 'X', careers_url: `https://www.workstream.us/j/${HEX}` }, flaky);
    check(r.length === 1 && asked.filter((u) => u === `https://www.workstream.us/j/${HEX}/positions`).length === 2, 'a transient 503 on the slug discovery is retried');
  }

  // guard: no request for a bad entry
  {
    let n = 0;
    let err = null;
    try { await p.fetch({ name: 'X', careers_url: 'https://evil.example/j/abcd1234/x' }, { fetchText: async () => { n++; return ''; } }); } catch (e) { err = e; }
    check(err && n === 0, 'a foreign host throws before any request');
  }

  // empty vs broken
  check((await p.fetch(ENTRY, { sleep: async () => {}, fetchText: async () => page([]) })).length === 0, 'a well-formed page with no cards is an empty board');
  for (const [label, html] of [['an empty body', ''], ['an unrelated page', '<html><body>Hello</body></html>'], ['posting links but no cards', `<html><script>var totalPages = 1;</script><a href="${BASE}/x-1/cook-0000000a">Cook</a></html>`]]) {
    let err = null;
    try { await p.fetch(ENTRY, { sleep: async () => {}, fetchText: async () => html }); } catch (e) { err = e; }
    check(err && /^workstream: /.test(err.message), `${label} throws a descriptive error`);
  }
  let bad = null;
  try { parseWorkstreamPage('<html></html>', HEX, 'acme-cafe', 'X'); } catch (e) { bad = e; }
  check(bad && /no position cards and no totalPages/.test(bad.message), 'the parser error says what is missing');

  // pagination
  {
    let n = 0;
    const urls = [];
    const many = { sleep: async () => {}, fetchText: async (u) => { n++; urls.push(u); return page([card(n * 10, `Role ${n}`)], 9999); } };
    const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
    const quietAll = async (fn) => {
      const err = console.error;
      const errors = [];
      console.error = (...a) => errors.push(a.join(' '));
      try { const r = await quiet(fn); return { ...r, errors }; } finally { console.error = err; }
    };
    // (c) entry max_pages: an explicit sample, honoured and reported (entry-limit).
    const { value, errors } = await quietAll(() => p.fetch({ ...ENTRY, max_pages: 3 }, many));
    check(n === 3 && value.length === 3 && urls[1].endsWith('/positions?page=2'), 'entry max_pages stops the walk although the page reports more');
    check(boardTruncation(value)?.reason === 'entry-limit' && errors.some((w) => /ExampleCo partly read \(entry-limit/.test(w)), 'entry max_pages is reported partial (entry-limit), never silent');

    // (a) 600 pages of 10 = 6,000 postings: 30x the old 20-page default, 3x the old 200-page cap.
    n = 0;
    const delays = [];
    const big = {
      sleep: async (ms) => { delays.push(ms); },
      fetchText: async (u) => {
        n++;
        const pg = Number(new URL(u).searchParams.get('page') || 1);
        // Past the last page Workstream serves the list with no cards.
        return page(pg > 600 ? [] : Array.from({ length: 10 }, (_, i) => card(100000 + (pg - 1) * 10 + i, `Role ${pg}-${i}`)), 600);
      },
    };
    const whole = await quietAll(() => p.fetch(ENTRY, big));
    check(whole.value.length === 6000 && new Set(whole.value.map((j) => j.url)).size === 6000 && n === 601 && !boardTruncation(whole.value) && whole.errors.length === 0 && whole.warnings.length === 0,
      `a 6,000-posting board (600 pages, 3x the old 200-page cap) is read whole and ends on its natural end (the empty page after the last), silently (got ${whole.value.length} jobs, ${n} requests)`);
    check(delays.length === 600 && delays.every((d) => d === 500), 'keeps the 500 ms pause between pages');

    // A totalPages that understates the board is not the end: fresh postings on
    // the pages past it are read (PRRT_kwDOR50T8s7FbWJ8, PRRT_kwDOR50T8s7FbWLP).
    n = 0;
    const under = await quietAll(() => p.fetch(ENTRY, { sleep: async () => {}, fetchText: async (u) => {
      n++;
      const pg = Number(new URL(u).searchParams.get('page') || 1);
      return page(pg > 4 ? [] : [card(200 + pg, `Role ${pg}`)], 2);
    } }));
    check(under.value.length === 4 && n === 5 && !boardTruncation(under.value), `an understated totalPages (2) does not end a 4-page board (got ${under.value.length} jobs, ${n} requests)`);

    // A server that ignores ?page= ends on the repeated page, not on a cap.
    n = 0;
    const stuck = await quietAll(() => p.fetch(ENTRY, { sleep: async () => {}, fetchText: async () => { n++; return page([card(7, 'Same')], 9999); } }));
    check(n === 2 && stuck.value.length === 1 && !boardTruncation(stuck.value), 'a server ignoring ?page= ends on the repeated page');

    // A later page that is not Workstream markup keeps what was read, named for what it is.
    n = 0;
    const reshaped = await quietAll(() => p.fetch(ENTRY, { sleep: async () => {}, fetchText: async () => (++n === 1 ? page([card(1, 'Cook')], 3) : '<html></html>') }));
    check(reshaped.value.length === 1 && boardTruncation(reshaped.value)?.reason === 'malformed-page', 'a reshaped later page keeps the pages read, reported malformed-page');

    n = 0;
    const probe = await quiet(() => p.fetch(ENTRY, { ...many, maxPages: 1 }));
    check(n === 1 && !probe.value.truncated && probe.warnings.length === 0, '(b) ctx.maxPages: 1 makes exactly one list request, with no truncation warning');

    n = 0;
    const two = await p.fetch(ENTRY, { sleep: async () => {}, fetchText: async () => { n++; return page(n > 2 ? [] : [card(n * 10, `Role ${n}`)], 2); } });
    check(n === 3 && two.length === 2 && !two.truncated, 'the walk ends on the empty page past the last one, complete');

    n = 0;
    const flaky = { sleep: async () => {}, fetchText: async () => { n++; if (n === 1) return page([card(1, 'Cook')], 5); const e = new Error('HTTP 500'); e.status = 500; throw e; } };
    const f = await quiet(() => p.fetch(ENTRY, flaky));
    check(f.value.length === 1 && f.value.truncated?.reason === 'fetch-error' && !f.warnings.some((w) => w.includes('raise max_pages')), 'a failing page 2 keeps page 1 and does not warn "raise max_pages"');

    const boom = new Error('HTTP 503');
    boom.status = 503;
    let seenErr = null;
    try { await p.fetch(ENTRY, { sleep: async () => {}, maxPages: 1, fetchText: async () => { throw boom; } }); } catch (e) { seenErr = e; }
    check(seenErr === boom, 'a ctx.fetchText rejection propagates unwrapped while ctx.maxPages is set');
  }
} catch (e) {
  fail(`workstream provider tests crashed: ${e.message}`);
}
