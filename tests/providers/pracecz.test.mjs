// tests/providers/pracecz.test.mjs
import { pass, fail, ROOT, rmSync } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { isDeepStrictEqual } from 'util';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — pracecz');

const ID = 'b2180f86-f899-4b62-85c0-bc5155591152';
const item = (over = {}) => ({
  searchInfo: { isPromoted: false },
  metadata: { advertId: ID, publishedAt: '2026-10-20T15:36:43+02:00' },
  advert: {
    title: 'Site Reliability Engineer', language: 'en',
    workLocation: { places: [{ city: 'Praha-Michle' }], type: 'PARTIALLY_REMOTE' },
    salary: { min: 100000, max: 115000, currency: 'czk', period: 'MONTH', displayMode: 'SHOW_ALL' }
  },
  company: { publicName: 'Thales DIS Czech Republic s.r.o.' },
  deprecated: { recruitmentId: 2001441278 },
  ...over,
});
const page = (items, totalItems = items.length) =>
  `<html><script>self.__next_f.push(${JSON.stringify([1, `14:["$","$L4e",null,${JSON.stringify({ totalItems, currentPageItems: items })}]\n`])})</script></html>`;

const advert = (over) => ({ ...item().advert, ...over });
const withSalary = (over) => item({ advert: advert({ salary: { ...item().advert.salary, ...over } }) });

const fullPage = (total) => (url) => {
  const n = new URL(url).searchParams.get('page') || '1';
  return page(Array.from({ length: 40 }, (_, i) => item({ metadata: { advertId: `${n}-${i}`, publishedAt: '2026-10-20T15:36:43+02:00' } })), total);
};

const stub = (respond, extra = {}) => {
  const calls = [];
  const ctx = { ...extra, sleep: async () => { }, fetchText: async (url, opts) => { calls.push({ url, opts }); return respond(url); } };
  return { calls, ctx };
};

const pageOf = (url) => new URL(url).searchParams.get('page') || '1';

/** What ctx.fetch* throws under redirect:'manual' for a 3xx (providers/_http.mjs): status + Location. */
const redirectTo = (location) => Object.assign(new Error('HTTP 302 Found'), { status: 302, location });

/** The same search at another page, as prace.cz's own Location writes it. */
const samePage = (url, n) => { const u = new URL(url); if (n > 1) u.searchParams.set('page', String(n)); else u.searchParams.delete('page'); return u.pathname + u.search; };

/**
 * A search of TOTAL offers, 40 a page; like prace.cz, a page past the last
 * redirects to the last page of the same search.
 */
const board = (TOTAL) => (url) => {
  const n = Number(pageOf(url));
  const last = Math.max(1, Math.ceil(TOTAL / 40));
  if (n > last) throw redirectTo(samePage(url, last));
  const from = (n - 1) * 40;
  return page(Array.from({ length: Math.min(40, TOTAL - from) }, (_, i) => item({ metadata: { advertId: `a-${from + i}`, publishedAt: '2026-10-20T15:36:43+02:00' } })), TOTAL);
};

const withTmpCwd = async (setup, run) => {
  const tmp = mkdtempSync(join(tmpdir(), 'career-ops-pracecz-fallback-'));
  const cwdBefore = process.cwd();
  const rootEnvBefore = { root: process.env.CAREER_OPS_ROOT, dir: process.env.CAREER_OPS_DATA_DIR };
  try {
    setup(tmp);
    process.chdir(tmp);
    process.env.CAREER_OPS_ROOT = tmp;
    process.env.CAREER_OPS_DATA_DIR = '';
    return await run();
  } finally {
    if (rootEnvBefore.root === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = rootEnvBefore.root;
    if (rootEnvBefore.dir === undefined) delete process.env.CAREER_OPS_DATA_DIR;
    else process.env.CAREER_OPS_DATA_DIR = rootEnvBefore.dir;
    process.chdir(cwdBefore);
    rmSync(tmp, { recursive: true, force: true });
  }
};

const captureStderr = async (run) => {
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(' '));
  try {
    await run();
  } finally {
    console.error = original;
  }
  return lines.join('\n');
};

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/pracecz.mjs')).href);
  const pracecz = mod.default;
  const { buildSearchUrl, extractResults, normalizeItem } = mod;

  if (pracecz.id === 'pracecz') pass('pracecz.id is "pracecz"');
  else fail(`pracecz.id is ${JSON.stringify(pracecz.id)}`);

  {
    const hit = pracecz.detect({ provider: 'pracecz' });
    if (hit && hit.url === 'https://www.prace.cz/nabidky/') pass('pracecz.detect() claims explicit provider config');
    else fail(`pracecz.detect() returned ${JSON.stringify(hit)}`);

    for (const [label, entry] of [
      ['another provider id', { provider: 'jobscz' }],
      ['a bare careers_url', { careers_url: 'https://www.prace.cz/nabidky/' }],
      ['junk input', null],
    ]) {
      let out;
      try {
        out = pracecz.detect(entry);
      } catch (err) {
        fail(`pracecz.detect() threw on ${label}: ${err.message}`);
        continue;
      }
      if (out === null) pass(`pracecz.detect() returns null for ${label} (no throw)`);
      else fail(`pracecz.detect() should return null for ${label}, got ${JSON.stringify(out)}`);
    }
  }

  for (const [args, want] of [
    [['python', 1, ''], 'https://www.prace.cz/nabidky/?q=python'],
    [['backend developer', 2, 'brno'], 'https://www.prace.cz/nabidky/brno/?q=backend%20developer&page=2'],
  ]) {
    const got = buildSearchUrl(...args);
    if (got === want) pass(`buildSearchUrl(${JSON.stringify(args).slice(1, -1)}) → ${want}`);
    else fail(`buildSearchUrl(${JSON.stringify(args).slice(1, -1)}) = ${got}, want ${want}`);
  }

  {
    const got = extractResults(page([item()], 63));
    if (got.totalItems === 63 && got.items.length === 1) pass('extractResults reads totalItems and currentPageItems from the RSC chunk');
    else fail(`extractResults returned totalItems=${got.totalItems}, ${got.items.length} item(s)`);
  }

  {
    const title = 'Dev [Senior] "x" \\ y';
    const got = extractResults(page([item({ advert: advert({ title }) })])).items[0]?.advert?.title;
    if (got === title) pass('extractResults keeps brackets, quotes and backslashes inside strings intact');
    else fail(`title through extractResults = ${JSON.stringify(got)}`);

    const unbalanced = 'q "]" \\" [';
    let kept;
    try {
      kept = extractResults(page([item({ advert: advert({ title: unbalanced }) })])).items[0]?.advert?.title;
    } catch (err) {
      kept = `threw: ${err.message}`;
    }
    if (kept === unbalanced) pass('extractResults keeps an unbalanced bracket and an escaped quote inside a string intact');
    else fail(`unbalanced title through extractResults = ${JSON.stringify(kept)}`);
  }

  {
    const got = extractResults(page([], 0));
    if (isDeepStrictEqual(got, { totalItems: 0, items: [] })) pass('extractResults returns { totalItems: 0, items: [] } for an empty result');
    else fail(`empty page returned ${JSON.stringify(got)}`);
  }

  try {
    extractResults('<html></html>');
    fail('extractResults should throw for a page with no RSC payload');
  } catch (err) {
    if (/pracecz/.test(err.message)) pass('extractResults throws for a page with no RSC payload');
    else fail(`extractResults threw an unexpected error: ${err.message}`);
  }

  try {
    extractResults(`<html><script>self.__next_f.push(${JSON.stringify([1, '14:["$","$L4e",null,{"totalItems":63,"currentPageItems":"$L5"}]\n15:["a","b"]\n'])})</script></html>`);
    fail('extractResults should throw when currentPageItems is an RSC reference');
  } catch (err) {
    if (/pracecz/.test(err.message)) pass('extractResults throws when currentPageItems is an RSC reference instead of binding a later array');
    else fail(`extractResults threw an unexpected error: ${err.message}`);
  }

  {
    const want = {
      title: 'Site Reliability Engineer',
      url: 'https://www.prace.cz/nabidka/b2180f86-f899-4b62-85c0-bc5155591152/',
      company: 'Thales DIS Czech Republic s.r.o.',
      location: 'Praha-Michle',
      postedAt: Date.parse('2026-10-20T15:36:43+02:00'),
      language: 'en',
      salary: { min: 1200000, max: 1380000, currency: 'CZK' },
    };
    const got = normalizeItem(item());
    if (isDeepStrictEqual(got, want)) pass('normalizeItem maps title, url, company, location, postedAt, language and annualized salary');
    else fail(`normalizeItem returned ${JSON.stringify(got)}`);
  }

  {
    const got = normalizeItem(item({ extended: { careerPage: { url: 'https://rohde-schwarz.jobs.cz/pd/2001441162?originJobAdUuid=x' } } }))?.url;
    if (got === 'https://rohde-schwarz.jobs.cz/pd/2001441162') pass('normalizeItem uses a *.jobs.cz careerPage url without its query');
    else fail(`careerPage url = ${JSON.stringify(got)}`);

    for (const bad of ['https://evil.example/pd/1', 'http://a.jobs.cz/pd/1']) {
      const url = normalizeItem(item({ extended: { careerPage: { url: bad } } }))?.url;
      if (url === `https://www.prace.cz/nabidka/${ID}/`) pass(`normalizeItem ignores careerPage ${bad}`);
      else fail(`careerPage ${bad} gave url ${JSON.stringify(url)}`);
    }
  }

  for (const [label, over] of [
    ['displayMode NO', { displayMode: 'NO' }],
    ['period HOUR', { period: 'HOUR' }],
  ]) {
    const got = normalizeItem(withSalary(over));
    if (got && !('salary' in got)) pass(`normalizeItem omits salary for ${label}`);
    else fail(`${label}: ${JSON.stringify(got)}`);
  }

  {
    const got = normalizeItem(item({ advert: advert({ salary: { min: 900000, currency: 'czk', period: 'YEAR', displayMode: 'SHOW_ALL' } }) }))?.salary;
    if (isDeepStrictEqual(got, { min: 900000, currency: 'CZK' })) pass('normalizeItem keeps a yearly min-only salary as is');
    else fail(`yearly min-only salary = ${JSON.stringify(got)}`);
  }

  for (const [places, want] of [
    [[{ city: 'Brno' }], 'Remote, Brno'],
    [[], 'Remote'],
  ]) {
    const got = normalizeItem(item({ advert: advert({ workLocation: { places, type: 'FULL_REMOTE' } }) }))?.location;
    if (got === want) pass(`normalizeItem location for FULL_REMOTE with ${places.length} place(s) → ${want}`);
    else fail(`FULL_REMOTE location = ${JSON.stringify(got)}, want ${want}`);
  }

  for (const [label, bad] of [
    ['no advert.title', item({ advert: advert({ title: undefined }) })],
    ['no metadata.advertId', item({ metadata: { publishedAt: '2026-10-20T15:36:43+02:00' } })],
  ]) {
    const got = normalizeItem(bad);
    if (got === null) pass(`normalizeItem returns null for ${label}`);
    else fail(`normalizeItem with ${label} = ${JSON.stringify(got)}`);
  }

  {
    const { calls, ctx } = stub(() => page([item()]));
    await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['backend developer', 'data engineer'] } }, ctx);
    if (calls.length === 2 && calls.every((c) => new URL(c.url).searchParams.getAll('q').length === 1)) pass('pracecz.fetch() sends one request per keyword, each with one q value');
    else fail(`pracecz.fetch() requested ${JSON.stringify(calls.map((c) => c.url))}`);

    // 'manual': a 3xx is never followed, only its Location read.
    if (calls.length && calls.every((c) => c.opts?.redirect === 'manual')) pass('pracecz.fetch() passes redirect:"manual" (never follows) on every request');
    else fail(`pracecz.fetch() opts = ${JSON.stringify(calls.map((c) => c.opts))}`);
  }

  {
    const { calls, ctx } = stub(board(81));
    await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, ctx);
    const pages = calls.map((c) => pageOf(c.url));
    if (isDeepStrictEqual(pages, ['1', '2', '3'])) pass('pracecz.fetch() walks pages until the short last page and no further');
    else fail(`pracecz.fetch() requested pages ${JSON.stringify(pages)}`);
  }

  {
    // Pagination ends only on proof of the search's end (providers/_paginate.mjs):
    // the old code stopped at 10 pages by default (max_pages clamped to 1500).
    const big = stub(board(240000)); // 6,000 pages: 4x the old 1500-page ceiling
    let jobs = [];
    const text = await captureStderr(async () => { jobs = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, big.ctx); });
    // 6,000 full pages, then page 6,001 redirects (refused): the source's own end.
    if (jobs.length === 240000 && big.calls.length === 6001 && !boardTruncation(jobs) && text === '') pass('pracecz.fetch() reads a 6,000-page search whole and ends on the redirect past the last page, unmarked');
    else fail(`big search: ${jobs.length} jobs, ${big.calls.length} requests, truncated = ${JSON.stringify(boardTruncation(jobs))}, stderr ${JSON.stringify(text)}`);

    // An entry max_pages is an explicit sample: honoured, and reported partial.
    const sampled = stub(board(400));
    let capped = [];
    const sText = await captureStderr(async () => { capped = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] }, max_pages: 2 }, sampled.ctx); });
    const t = boardTruncation(capped);
    if (sampled.calls.length === 2 && capped.length === 80 && t?.reason === 'entry-limit' && /Acme partly read \(entry-limit/.test(sText)) pass('pracecz.fetch() treats entry max_pages as a reported partial read (entry-limit)');
    else fail(`max_pages=2: ${sampled.calls.length} request(s), t=${JSON.stringify(t)}, stderr ${JSON.stringify(sText)}`);

    // A short last page ends the board even when the total read on page 1
    // promised more: no warning, no mark.
    const shrunk = stub((url) => (pageOf(url) === '1'
      ? page(Array.from({ length: 40 }, (_, i) => item({ metadata: { advertId: `1-${i}`, publishedAt: '2026-10-20T15:36:43+02:00' } })), 400)
      : page([item({ metadata: { advertId: '2-0', publishedAt: '2026-10-20T15:36:43+02:00' } })], 41)));
    let shrunkJobs = [];
    const shrunkText = await captureStderr(async () => { shrunkJobs = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, shrunk.ctx); });
    if (shrunk.calls.length === 2 && shrunkJobs.length === 41 && !boardTruncation(shrunkJobs) && shrunkText === '') pass('pracecz.fetch() treats a short last page as the end of the board, whatever page 1 reported');
    else fail(`short last page: ${shrunkJobs.length} jobs, truncated = ${JSON.stringify(shrunkJobs.truncated)}, stderr ${JSON.stringify(shrunkText)}`);

    // A page-1 redirect is not an end: it is a broken search (unknown location slug answers 404, a redirect is refused).
    let caught = null;
    try { await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, stub(() => { throw redirectTo('/prace/?q=x'); }).ctx); } catch (e) { caught = e; }
    if (caught && /all 1 keyword request\(s\) failed/.test(caught.message)) pass('pracecz.fetch() does not read a page-1 redirect as an empty search');
    else fail(`page-1 redirect: ${caught && caught.message}`);

    // A keyword whose page 1 failed outranks a later keyword's entry-limit
    // sample: that share was never read (PRRT_kwDOR50T8s7FbTEf).
    {
      const mixed = stub((url) => { if (new URL(url).searchParams.get('q') === 'bad') throw new Error('network error'); return board(400)(url); });
      let mixedJobs = [];
      await captureStderr(async () => { mixedJobs = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['bad', 'x'] }, max_pages: 1 }, mixed.ctx); });
      const t = boardTruncation(mixedJobs);
      if (t?.reason === 'fetch-error') pass('pracecz.fetch(): an earlier keyword failure is reported over a later entry-limit sample');
      else fail(`failure vs sample: ${JSON.stringify(t)}`);
    }

    // A full page whose rows carry no advertId is still a full page: the walk
    // reads on, it does not read "no new ids" (PRRT_kwDOR50T8s7FbTEb).
    {
      const noIds = stub((url) => {
        const n = pageOf(url);
        if (n === '1') return page(Array.from({ length: 40 }, (_, i) => item({ metadata: { advertId: `p1-${i}`, publishedAt: '2026-10-20T15:36:43+02:00' } })), 81);
        if (n === '2') return page(Array.from({ length: 40 }, (_, i) => item({ metadata: { advertId: undefined, publishedAt: '2026-10-20T15:36:43+02:00' }, title: `No id ${i}` })), 81);
        return page([item({ metadata: { advertId: 'late', publishedAt: '2026-10-20T15:36:43+02:00' } })], 81);
      });
      let got = [];
      await captureStderr(async () => { got = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, noIds.ctx); });
      if (noIds.calls.length === 3 && got.length === 41) pass('pracecz.fetch() reads past a full page of id-less rows to the next page');
      else fail(`id-less page: ${noIds.calls.length} requests, ${got.length} jobs`);
    }

    // A later page redirected anywhere but the same search's earlier page (a
    // challenge, a login) is a failed page, not the end (PRRT_kwDOR50T8s7FbTEX).
    for (const [label, loc] of [['a challenge page', 'https://www.prace.cz/challenge?return=x'], ['another host', 'https://evil.example/prace/?q=x'], ['another search', '/prace/?q=y']]) {
      const off = stub((url) => (pageOf(url) === '1' ? board(400)(url) : (() => { throw redirectTo(loc); })()));
      let offJobs = [];
      await captureStderr(async () => { offJobs = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, off.ctx); });
      const t = boardTruncation(offJobs);
      if (offJobs.length === 40 && t?.reason === 'fetch-error') pass(`pracecz.fetch() reads a later redirect to ${label} as a failed page (partial), not the end`);
      else fail(`later redirect to ${label}: ${offJobs.length} jobs, t=${JSON.stringify(t)}`);
    }
  }

    {
      const { calls, ctx } = stub(fullPage(400), { maxPages: 1 });
      let probed = [];
      const text = await captureStderr(async () => { probed = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, ctx); });
      if (calls.length === 1 && text === '') pass('pracecz.fetch() honors ctx.maxPages:1 with exactly one request and no warning');
      else fail(`ctx.maxPages=1: ${calls.length} request(s), stderr ${JSON.stringify(text)}`);
      if (probed.truncated === undefined) pass('pracecz.fetch() leaves the one-page probe unmarked');
      else fail(`ctx.maxPages=1 probe was marked: ${JSON.stringify(probed.truncated)}`);

      const err = new Error('probe budget');
      let caught = null;
      try {
        await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, stub(() => { throw err; }, { maxPages: 1 }).ctx);
      } catch (e) {
        caught = e;
      }
      if (caught === err) pass('pracecz.fetch() propagates a fetch rejection unwrapped while ctx.maxPages is set');
      else fail(`probe rejection was rewrapped or swallowed: ${caught && caught.message}`);
    }

    {
      let fetched = [];
      const respond = (url) => {
        if (pageOf(url) === '2') throw new Error('boom');
        return board(81)(url);
      };
      const text = await captureStderr(async () => {
        fetched = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, stub(respond).ctx);
      });
      if (fetched.length === 40 && text.includes('pracecz')) pass('pracecz.fetch() keeps page-1 jobs and warns when page 2 fails');
      else fail(`page-2 failure: ${fetched.length} jobs, stderr ${JSON.stringify(text)}`);
      // The board was only partly read, so scan.mjs must log it partial, not reachable.
      if (fetched.truncated?.reason === 'fetch-error' && fetched.truncated.fetched === 40) pass('pracecz.fetch() marks the board partial when a later page fails');
      else fail(`page-2 failure truncated = ${JSON.stringify(fetched.truncated)}`);
    }

    {
      let fetched = [];
      const respond = (url) => {
        if (url.includes('q=bad')) throw new Error('boom');
        return page([item()]);
      };
      const text = await captureStderr(async () => {
        fetched = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['bad', 'good'] } }, stub(respond).ctx);
      });
      if (fetched.length === 1 && text.includes('page 1 failed')) pass('pracecz.fetch() keeps the other keywords and warns when one keyword fails on page 1');
      else fail(`one keyword failing: ${fetched.length} jobs, stderr ${JSON.stringify(text)}`);
      if (fetched.truncated?.reason === 'fetch-error' && fetched.truncated.fetched === 1) pass('pracecz.fetch() marks the board partial when one keyword fails and another answers');
      else fail(`one keyword failing truncated = ${JSON.stringify(fetched.truncated)}`);
    }

    {
      try {
        await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['a', 'b'] } }, stub(() => { throw new Error('boom'); }).ctx);
        fail('pracecz.fetch() should throw when every keyword request fails');
      } catch (err) {
        if (/all 2 keyword request\(s\) failed/.test(err.message)) pass('pracecz.fetch() throws when every keyword fails');
        else fail(`pracecz.fetch() threw an unexpected error on total outage: ${err.message}`);
      }
    }

    {
      const fetched = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['a', 'b'] } }, stub(() => page([item()])).ctx);
      if (fetched.length === 1) pass('pracecz.fetch() dedups an offer returned for two keywords');
      else fail(`pracecz.fetch() returned ${fetched.length} rows for one shared offer`);
      if (fetched.truncated === undefined) pass('pracecz.fetch() leaves a board unmarked when every keyword answers');
      else fail(`fully read board was marked: ${JSON.stringify(fetched.truncated)}`);
    }

    {
      const branded = item({ extended: { careerPage: { url: 'https://acme.jobs.cz/pd/1' } } });
      const fetched = await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['a', 'b'] } }, stub((url) => page([url.includes('q=a') ? branded : item()])).ctx);
      if (fetched.length === 1) pass('pracecz.fetch() dedups one advertId seen under two URLs');
      else fail(`pracecz.fetch() returned ${fetched.length} rows for one advertId under two URLs`);
    }

    {
      let message = '';
      try {
        await pracecz.fetch({ provider: 'pracecz', name: 'Acme', pracecz: { keywords: ['x'] } }, stub(() => page([item({ advert: advert({ title: undefined }) })], 5)).ctx);
      } catch (err) {
        message = err.message;
      }
      if (/^pracecz: "x" reports 5 offers but none parsed/.test(message)) pass('pracecz.fetch() throws when the page reports offers but no item normalizes');
      else fail(`items without advert.title: ${JSON.stringify(message)}`);
    }

    {
      const { calls, ctx } = stub(() => page([item()]));
      await withTmpCwd(
        (tmp) => {
          mkdirSync(join(tmp, 'config'));
          writeFileSync(join(tmp, 'config', 'profile.yml'), 'target_roles:\n  primary:\n    - Data Engineer\n');
        },
        () => pracecz.fetch({ provider: 'pracecz', name: 'Acme' }, ctx),
      );
      if (calls.length && calls[0].url.includes('q=Data%20Engineer')) pass('pracecz.fetch() falls back to config/profile.yml target_roles');
      else fail(`pracecz.fetch() fallback requested ${JSON.stringify(calls.map((c) => c.url))}`);

      let message = '';
      try {
        await withTmpCwd(() => { }, () => pracecz.fetch({ provider: 'pracecz', name: 'Acme' }, stub(() => page([item()])).ctx));
      } catch (err) {
        message = err.message;
      }
      if (/no pracecz\.keywords/.test(message)) pass('pracecz.fetch() throws a clear error when no keywords and no profile fallback exist');
      else fail(`pracecz.fetch() with no keywords: ${JSON.stringify(message)}`);
    }
  } catch (e) {
    fail(`pracecz provider tests crashed: ${e.message}`);
  }
