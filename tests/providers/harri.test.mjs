// tests/providers/harri.test.mjs — provider-contract tests for providers/harri.mjs.
// Fictional fixtures in the shape the public Harri gateway answers (checked live 2026-12-09).
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — harri');

const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const PROFILE = { data: { id: 4242, type: 'brand', is_archived: false } };
const row = (id, over = {}) => ({
  id,
  aliasPosition: `Cook ${id}`,
  position: { name: 'Cook' },
  brand: { name: 'Acme Kitchen', slug: 'AcmeKitchen' },
  locations: [{ city: 'Leeds', state: 'England', country: 'United Kingdom' }],
  publishTime: '2026-12-01T10:00:00Z',
  ...over,
});
const search = (rows, hits = rows.length) => ({ data: { hits, results: rows } });
const quiet = async (fn) => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(String(m));
  try { return { value: await fn(), warnings }; } finally { console.warn = warn; }
};
/** ctx whose profile call answers `profile` and whose search calls come from `next(startOffset, callIndex)`. */
const mkCtx = (next, calls = [], profile = PROFILE) => ({
  sleep: async () => {},
  fetchJson: async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes('/profile/slug/')) return profile;
    return next(JSON.parse(opts.body).start, calls.length - 1);
  },
});
const ENTRY = { name: 'ExampleCo', careers_url: 'https://harri.com/AcmeKitchen' };

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/harri.mjs')).href);
  const p = mod.default;
  const { parseHarriPage } = mod;

  check(p.id === 'harri', 'harri.id is "harri"');

  check(p.detect({ careers_url: 'https://harri.com/AcmeKitchen' })?.url === 'https://harri.com/AcmeKitchen', 'detect() claims harri.com/<slug>');
  check(p.detect({ careers_url: 'https://www.harri.com/Acme-Kitchen/job/123' })?.url === 'https://harri.com/Acme-Kitchen', 'detect() claims www.harri.com and a deeper posting URL');
  for (const [label, e] of [
    ['marketplace jobs page', { careers_url: 'https://harri.com/jobs' }],
    ['reserved segment', { careers_url: 'https://harri.com/search?q=x' }],
    ['bare host', { careers_url: 'https://harri.com/' }],
    ['other host', { careers_url: 'https://example.com/AcmeKitchen' }],
    ['suffix-spoofed host', { careers_url: 'https://harri.com.evil.example/AcmeKitchen' }],
    ['path-spoofed host', { careers_url: 'https://evil.example/harri.com/AcmeKitchen' }],
    ['gateway host', { careers_url: 'https://gateway.harri.com/AcmeKitchen' }],
    ['non-https', { careers_url: 'http://harri.com/AcmeKitchen' }],
    ['malformed url', { careers_url: '::' }],
    ['null url', { careers_url: null }],
    ['number url', { careers_url: 7 }],
    ['missing entry', undefined],
  ]) check(p.detect(e) === null, `detect() returns null for ${label}`);

  // normalization, redirect:'error', POST body, listingIdentity
  const calls = [];
  const jobs = await p.fetch(ENTRY, mkCtx(() => search([
    row(11, { aliasPosition: 'Chef &amp; Baker' }),
    row('x/y'),
    row(13, { aliasPosition: '', position: { name: '' } }),
    row(14, { locations: [] , publishTime: 'not a date' }),
    { aliasPosition: 'No id' },
    row('\uD800'),
    row(' 42 ', { aliasPosition: 'Padded id' }),
    row('a\u0001b', { aliasPosition: 'Control id' }),
  ]), calls));
  check(jobs.length === 5, `fetch keeps rows with an id and a title (got ${jobs.length})`);
  check(jobs[4].title === 'Control id' && !('listingIdentity' in jobs[4]), 'an id with a control character keeps the posting but gets no listingIdentity');
  check(jobs[0].title === 'Chef & Baker' && jobs[0].url === 'https://harri.com/AcmeKitchen/job/11' && jobs[0].company === 'Acme Kitchen' && jobs[0].location === 'Leeds, England, United Kingdom', 'row is normalized and the title entity decoded');
  check(jobs[0].postedAt === Date.parse('2026-12-01T10:00:00Z') && jobs[2].postedAt === undefined, 'postedAt is parsed, and a bad date is omitted (NaN-safe)');
  check(jobs[1].url === 'https://harri.com/AcmeKitchen/job/x%2Fy', 'a host-controlled id is encoded in the url');
  check(JSON.stringify(jobs[0].listingIdentity) === JSON.stringify({ ats_provider: 'harri', board_slug: 'AcmeKitchen', posting_id: '11' }), 'listingIdentity carries provider, slug (as configured) and payload id');
  check(jobs[3].url === 'https://harri.com/AcmeKitchen/job/42' && !('listingIdentity' in jobs[3]), 'a padded payload id keeps the posting but gets no listingIdentity');
  check(calls.length === 2 && calls.every((c) => c.opts?.redirect === 'error'), 'the profile lookup and the search both pass redirect: "error"');
  const body = JSON.parse(calls[1].opts.body);
  check(calls[1].opts.method === 'POST' && body.brand_level_ids[0] === 4242 && body.size === 100 && body.start === 0, 'the search is a POST for the resolved brand id, 100 per page');
  {
    const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const seen = new Set();
    markOfferSeen(jobs[0], seen);
    check(isOfferSeen({ ...jobs[0], url: 'https://example.com/some/other/url' }, seen), 'the same posting at a second URL is already seen via listingIdentity');
  }

  // guard before any request
  {
    let n = 0;
    let err = null;
    try { await p.fetch({ name: 'X', careers_url: 'https://evil.example/AcmeKitchen' }, { sleep: async () => {}, fetchJson: async () => { n++; return {}; } }); } catch (e) { err = e; }
    check(err && n === 0, 'a foreign host throws before any request');
  }

  // profile must be a live brand
  for (const [label, prof] of [['archived brand', { data: { id: 1, type: 'brand', is_archived: true } }], ['a non-brand profile', { data: { id: 1, type: 'user' } }], ['an empty body', {}]]) {
    let err = null;
    try { await p.fetch(ENTRY, mkCtx(() => search([]), [], prof)); } catch (e) { err = e; }
    check(err && /not a live brand/.test(err.message), `${label} throws a descriptive error`);
  }

  // empty vs broken
  check((await p.fetch(ENTRY, mkCtx(() => search([])))).length === 0, 'present-and-empty results[] is an empty board');
  for (const [label, b] of [['{}', {}], ['no data', { status: 'x' }], ['results object', { data: { results: {} } }], ['string', 'oops'], ['null', null]]) {
    let err = null;
    try { await p.fetch(ENTRY, mkCtx(() => b)); } catch (e) { err = e; }
    check(err && /^harri: unexpected response for ExampleCo/.test(err.message), `a search body of ${label} throws a descriptive error`);
  }
  let bad = null;
  try { parseHarriPage({ status: 1 }, 's', 'X'); } catch (e) { bad = e; }
  check(bad && bad.message.includes('got: [status]'), 'the error names the keys it got');

  // pagination
  {
    const full = (start, n = 100) => Array.from({ length: n }, (_, i) => row(start + i));
    const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
    let searches = 0;
    const many = mkCtx((start) => { searches++; return search(full(start + 1), 99999); });
    const { result: capped, errors: capErrors } = await captureConsoleErrors(() => p.fetch({ ...ENTRY, max_pages: 3 }, many));
    check(searches === 3 && capped.length === 300, 'an entry max_pages stops the walk although the source reports more hits');
    check(boardTruncation(capped)?.reason === 'entry-limit' && capErrors.some((w) => String(w).includes('partly read')), 'the entry limit is reported as a partial read (entry-limit), not a silent cap');

    // A board 3x past the old 200-page ceiling (and far past the old 20-page
    // default) is read whole, ending on its own short last page.
    searches = 0;
    const BIG = 60_050;
    const bigCtx = mkCtx((start) => { searches++; return search(full(start + 1, Math.max(0, Math.min(100, BIG - start))), BIG); });
    const { result: big, errors: bigErrors } = await captureConsoleErrors(() => p.fetch(ENTRY, bigCtx));
    check(big.length === BIG && new Set(big.map((j) => j.url)).size === BIG && searches === 601 && bigErrors.length === 0 && !boardTruncation(big), `a 60,050-posting board is read whole in 601 requests (got ${big.length} in ${searches})`);

    // hits is not an end rule: a board whose hits undercount keeps going until a short page.
    searches = 0;
    const under = await p.fetch(ENTRY, mkCtx((start) => { searches++; return search(full(start + 1, start < 300 ? 100 : 10), 150); }));
    check(under.length === 310 && searches === 4 && !boardTruncation(under), 'an understated hits total does not end the walk');

    // A server that ignores `start` ends on the page of already-seen rows.
    searches = 0;
    const loop = await p.fetch(ENTRY, mkCtx(() => { searches++; return search(full(1), 99999); }));
    check(loop.length === 100 && searches === 2 && boardTruncation(loop)?.reason === 'repeated-page', 'a server ignoring start ends on a page of already-seen rows, reported partial while hits says more');

    searches = 0;
    const probe = await quiet(() => p.fetch(ENTRY, { ...many, maxPages: 1 }));
    check(searches === 1 && !probe.value.truncated && probe.warnings.length === 0, 'ctx.maxPages: 1 makes exactly one search request, silent (no truncation)');
    searches = 0;
    const probeLimited = await p.fetch({ ...ENTRY, max_pages: 1 }, { ...many, maxPages: 1 });
    check(searches === 1 && !boardTruncation(probeLimited), 'a probe on a max_pages: 1 entry is still silent');

    searches = 0;
    const shortLast = await p.fetch(ENTRY, mkCtx((start) => { searches++; return start === 0 ? search(full(1), 102) : search(full(1001, 2), 102); }));
    check(searches === 2 && shortLast.length === 102 && !shortLast.truncated, 'a short last page ends the walk as complete');

    // a full page whose rows are partly malformed must not end the walk early
    searches = 0;
    const holes = mkCtx((start) => { searches++; return start === 0 ? search([...full(1, 99), { id: null }], 130) : search(full(2001, 30), 130); });
    const h = await p.fetch(ENTRY, holes);
    check(searches === 2 && h.length === 129, 'the short-page stop counts rows the source returned, not rows kept');

    const flaky = mkCtx((start) => { if (start === 0) return search(full(1), 500); const e = new Error('HTTP 500'); e.status = 500; throw e; });
    const f = await captureConsoleErrors(() => quiet(() => p.fetch(ENTRY, flaky)));
    check(f.result.value.length === 100 && boardTruncation(f.result.value)?.reason === 'fetch-error' && !f.errors.some((w) => String(w).includes('max_pages')), 'a failing page 2 keeps page 1, reported fetch-error');

    const boom = new Error('HTTP 503');
    boom.status = 503;
    let seenErr = null;
    try { await p.fetch(ENTRY, { sleep: async () => {}, maxPages: 1, fetchJson: async (u) => { if (u.includes('/profile/')) return PROFILE; throw boom; } }); } catch (e) { seenErr = e; }
    check(seenErr === boom, 'a ctx.fetchJson rejection propagates unwrapped while ctx.maxPages is set');
  }
  {
    // Rows without ids that share a 200-character prefix but differ after it are
    // distinct progress (full-row fingerprint): two such full pages do not read
    // as a repeat, so page three is fetched.
    const pad = 'x'.repeat(400);
    const idless = (pageN) => Array.from({ length: 100 }, (_, i) => ({ id: null, note: `${pad}|${pageN}-${i}` }));
    let n = 0;
    const jobs = await p.fetch(ENTRY, mkCtx(() => { n++; return n <= 2 ? search(idless(n)) : search([row(7001)]); }));
    check(n === 3 && jobs.length === 1, 'id-less rows that match only in a prefix are not read as a repeated page');
  }
} catch (e) {
  fail(`harri provider tests crashed: ${e.message}`);
}
