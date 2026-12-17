// tests/providers/higherme.test.mjs — provider-contract tests for providers/higherme.mjs.
// Fixtures are small and fictional; the payload shape is what the public
// `api.higherme.com/classic/jobs` endpoint answers (checked live 2026-12-09).
import { pass, fail, ROOT } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — higherme');

const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const row = (id, over = {}) => ({
  id: String(id),
  attributes: { title: `Role ${id}`, status: 'published', hide_job_from_search_engines: false, ...over.attributes },
  relations: { location: { attributes: { city: 'Springfield', state: { name: 'Illinois' }, country: { name: 'United States' } } } },
});
const page = (rows, lastPage = 1) => ({ data: rows, meta: { current_page: 1, last_page: lastPage, total: rows.length } });
const quiet = async (fn) => {
  const { warn, error } = console;
  const warnings = [];
  console.warn = (m) => warnings.push(String(m));
  console.error = (m) => warnings.push(String(m));
  try { return { value: await fn(), warnings }; } finally { console.warn = warn; console.error = error; }
};

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/higherme.mjs')).href);
  const p = mod.default;
  const { parseHigherMePage } = mod;

  check(p.id === 'higherme', 'higherme.id is "higherme"');

  // detect
  check(p.detect({ careers_url: 'https://app.higherme.com/careers/acme-co' })?.url === 'https://app.higherme.com/careers/acme-co', 'detect() claims app.higherme.com/careers/<brand>');
  check(p.detect({ api: 'https://app.higherme.com/careers/acme-co/', careers_url: 'https://example.com' })?.url === 'https://app.higherme.com/careers/acme-co', 'detect() honours api: and a trailing slash');
  for (const [label, e] of [
    ['other host', { careers_url: 'https://example.com/careers/acme' }],
    ['path-spoofed host', { careers_url: 'https://evil.example/app.higherme.com/careers/acme' }],
    ['suffix-spoofed host', { careers_url: 'https://app.higherme.com.evil.example/careers/acme' }],
    ['non-https', { careers_url: 'http://app.higherme.com/careers/acme' }],
    ['no brand', { careers_url: 'https://app.higherme.com/' }],
    ['malformed url', { careers_url: 'not a url' }],
    ['null url', { careers_url: null }],
    ['number url', { careers_url: 7 }],
    ['missing entry', undefined],
  ]) check(p.detect(e) === null, `detect() returns null for ${label}`);

  // normalization, redirect:'error', listingIdentity, entity decoding
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return page([
        row(1, { attributes: { title: 'Server &amp; Host' } }),
        row('abc/def'),
        row(3, { attributes: { status: 'draft' } }),
        row(4, { attributes: { hide_job_from_search_engines: true } }),
        row(5, { attributes: { title: '' } }),
        { id: null, attributes: { title: 'No id', status: 'published' } },
        row('\uD800'),
        row(' 7 ', { attributes: { title: 'Padded id' } }),
        row('a\u0001b', { attributes: { title: 'Control id' } }),
      ]);
    },
  };
  const jobs = await p.fetch({ name: 'ExampleCo', careers_url: 'https://app.higherme.com/careers/acme-co' }, ctx);
  check(jobs.length === 4, `fetch keeps published, visible rows with id and title (got ${jobs.length})`);
  check(jobs[3].title === 'Control id' && !('listingIdentity' in jobs[3]), 'an id with a control character keeps the posting but gets no listingIdentity');
  check(jobs[0].title === 'Server & Host' && jobs[0].url === 'https://app.higherme.com/jobs/1' && jobs[0].location === 'Springfield, Illinois, United States', 'row is normalized and the title entity is decoded');
  check(jobs[1].url === 'https://app.higherme.com/jobs/abc%2Fdef', 'a host-controlled id is encoded in the url');
  check(JSON.stringify(jobs[0].listingIdentity) === JSON.stringify({ ats_provider: 'higherme', board_slug: 'acme-co', posting_id: '1' }), 'listingIdentity carries provider, brand and payload id');
  check(jobs[2].url === 'https://app.higherme.com/jobs/7' && !('listingIdentity' in jobs[2]), 'a padded payload id keeps the posting but gets no listingIdentity');
  check(calls.length === 1 && calls.every((c) => c.opts?.redirect === 'error'), 'every request passes redirect: "error"');
  check(calls[0].url.startsWith('https://api.higherme.com/classic/jobs?') && decodeURIComponent(calls[0].url).includes('filters[brand.id]=acme-co'), 'the request is filtered by the entry brand');

  // listingIdentity dedup through scan.mjs
  {
    const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const seen = new Set();
    markOfferSeen(jobs[0], seen);
    const moved = { ...jobs[0], url: 'https://example.com/other/path/for/same/posting' };
    check(isOfferSeen(moved, seen), 'the same posting at a second URL is already seen via listingIdentity');
  }

  // allowlist guard: nothing is fetched for a bad entry
  {
    let n = 0;
    const guard = { fetchJson: async () => { n++; return page([]); }, sleep: async () => {} };
    let err = null;
    try { await p.fetch({ name: 'X', careers_url: 'https://evil.example/careers/acme' }, guard); } catch (e) { err = e; }
    check(err && n === 0, 'a foreign host throws before any request');
  }

  // empty vs broken
  check((await p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, { sleep: async () => {}, fetchJson: async () => page([]) })).length === 0, 'present-and-empty data[] is an empty board');
  for (const [label, body] of [['{}', {}], ['no meta', { data: [] }], ['data object', { data: {}, meta: {} }], ['string', 'oops'], ['null', null]]) {
    let err = null;
    try { await p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, { sleep: async () => {}, fetchJson: async () => body }); } catch (e) { err = e; }
    check(err && /^higherme: unexpected response for X/.test(err.message), `a body of ${label} throws a descriptive error`);
  }
  let bad = null;
  try { parseHigherMePage({ nope: 1 }, 'a', 'X'); } catch (e) { bad = e; }
  check(bad && bad.message.includes('got: [nope]'), 'the error names the keys it got');

  // pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // no page cap (the old default stopped at 20 pages = 2,000 postings).
  {
    const full = (start) => Array.from({ length: 100 }, (_, i) => row(start + i));
    let n = 0;
    const many = { sleep: async () => {}, fetchJson: async () => { n++; return page(full(n * 1000), 9999); } };

    // A 6,000-posting brand (3x the old 20-page default) is read whole and ends
    // on its meta.last_page, a full page: the live API answers HTTP 403 for a
    // page past last_page, so asking for it would turn a whole read into a failed one.
    const big = (TOTAL) => ({ sleep: async () => {}, fetchJson: async (u) => {
      n++;
      const pg = Number(new URL(u).searchParams.get('page'));
      if (pg > TOTAL / 100) throw Object.assign(new Error('HTTP 403'), { status: 403 });
      const from = (pg - 1) * 100;
      return { data: Array.from({ length: Math.max(0, Math.min(100, TOTAL - from)) }, (_, i) => row(from + i)), meta: { current_page: pg, last_page: TOTAL / 100, total: TOTAL } };
    } });
    n = 0;
    const whole = await quiet(() => p.fetch({ name: 'Big', careers_url: 'https://app.higherme.com/careers/acme' }, big(6000)));
    check(whole.value.length === 6000 && new Set(whole.value.map((j) => j.url)).size === 6000 && n === 60 && whole.warnings.length === 0 && !boardTruncation(whole.value),
      `a 6,000-posting brand is read whole (${whole.value.length} jobs, ${n} requests), unreported`);

    // A page of only unpublished rows is progress, not the end of the board.
    n = 0;
    const hidden = { sleep: async () => {}, fetchJson: async () => { n++; return n === 1 ? page(Array.from({ length: 100 }, (_, i) => row(i, { attributes: { status: 'draft' } })), 9) : n === 2 ? page([row(7000)], 9) : page([], 9); } };
    const h = await p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, hidden);
    check(h.length === 1 && n === 2, 'a page of only skipped (unpublished) rows does not end the walk');

    // An entry max_pages is an explicit sample: honoured, and reported partial (entry-limit).
    n = 0;
    const { value, warnings } = await quiet(() => p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme', max_pages: 3 }, many));
    check(n === 3 && value.length === 300, 'an entry max_pages stops the walk although the source has more');
    check(boardTruncation(value)?.reason === 'entry-limit' && warnings.some((w) => /X partly read \(entry-limit/.test(w)), 'the entry limit is reported partial (entry-limit), never silent');

    n = 0;
    const probe = await quiet(() => p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, { ...many, maxPages: 1 }));
    check(n === 1 && !probe.value.truncated && probe.warnings.length === 0, 'ctx.maxPages: 1 makes exactly one list request, with no truncation warning');

    n = 0;
    const shortLast = { sleep: async () => {}, fetchJson: async () => { n++; return n === 1 ? page(full(0), 2) : page([row(5000), row(5001)], 2); } };
    const s = await p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, shortLast);
    check(n === 2 && s.length === 102 && !s.truncated, 'a short last page ends the walk as complete');

    n = 0;
    const flaky = { sleep: async () => {}, fetchJson: async () => { n++; if (n === 1) return page(full(0), 5); const e = new Error('HTTP 500'); e.status = 500; throw e; } };
    const f = await quiet(() => p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, flaky));
    check(f.value.length === 100 && boardTruncation(f.value)?.reason === 'fetch-error' && !f.warnings.some((w) => w.includes('raise max_pages')), 'a failing page 2 keeps page 1, reported partial (fetch-error)');

    const boom = new Error('HTTP 503');
    boom.status = 503;
    let seenErr = null;
    try { await p.fetch({ name: 'X', careers_url: 'https://app.higherme.com/careers/acme' }, { sleep: async () => {}, maxPages: 1, fetchJson: async () => { throw boom; } }); } catch (e) { seenErr = e; }
    check(seenErr === boom, 'a ctx.fetchJson rejection propagates unwrapped while ctx.maxPages is set');
  }
} catch (e) {
  fail(`higherme provider tests crashed: ${e.message}`);
}
