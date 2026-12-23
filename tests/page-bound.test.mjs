// tests/page-bound.test.mjs — one page bound for every provider.
//
// A provider's walk is bounded by `max_pages` on the entry (the user's setting)
// and by `ctx.maxPages` (a caller's bound: verify-portals passes 1 to read a
// single page). Eight providers read only the first, so a health probe walked
// their whole entry bound instead of one page. The rule lives in
// providers/_page-bound.mjs now, and this file pins it three ways: the rule
// itself, a guard that no provider goes back to its own copy, and a request
// count through three real fetch() calls.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';

console.log('\nProviders — one page bound');

const PROVIDERS = ['4dayweek', 'arbeitnow', 'flowxtra', 'getonbrd', 'icims', 'justjoin', 'nofluffjobs', 'thehub'];

try {
  const { resolvePageBound } = await import(pathToFileURL(join(ROOT, 'providers/_page-bound.mjs')).href);

  // --- the rule
  const cases = [
    [{}, {}, { defaultMax: 3 }, 3, 'no setting, no caller bound → the default'],
    [{ max_pages: 7 }, {}, { defaultMax: 3 }, 7, 'the entry setting wins over the default'],
    [{ max_pages: 999 }, {}, { defaultMax: 3, cap: 50 }, 50, 'the entry setting is capped'],
    [{ max_pages: 7 }, { maxPages: 1 }, { defaultMax: 3 }, 1, "a caller's bound wins over the entry's"],
    [{ max_pages: 2 }, { maxPages: 9 }, { defaultMax: 3 }, 2, "a caller's bound wider than the entry keeps the entry's"],
    [{ max_pages: 'lots' }, {}, { defaultMax: 3 }, 3, 'an unreadable setting falls back to the default'],
    [{}, { maxPages: 0 }, { defaultMax: 4 }, 4, 'a zero caller bound is not a bound'],
  ];
  for (const [entry, ctx, options, expected, why] of cases) {
    const got = resolvePageBound(entry, ctx, options);
    if (got === expected) pass(`resolvePageBound: ${why}`);
    else fail(`resolvePageBound: ${why} — got ${got}, expected ${expected}`);
  }

  // --- the guard: no provider keeps its own copy of the rule
  for (const name of PROVIDERS) {
    const source = readFileSync(join(ROOT, `providers/${name}.mjs`), 'utf8');
    const usesShared = /resolvePageBound\(/.test(source);
    const ownCopy = /Number\(entry\.max_pages \|\|/.test(source)
      || /for \(let page(?:Num)? = [01]; page(?:Num)? < (?:ICIMS_)?MAX_PAGES;/.test(source);
    if (usesShared && !ownCopy) pass(`${name} takes its page bound from the shared rule`);
    else fail(`${name}: shared=${usesShared} ownCopy=${ownCopy}`);
  }

  // --- request counts through real fetch() calls
  const countRequests = async (provider, entry, ctx) => {
    let calls = 0;
    const counted = {
      ...ctx,
      fetchJson: async (...args) => { calls += 1; return ctx.fetchJson(...args); },
      fetchText: async (...args) => { calls += 1; return ctx.fetchText(...args); },
    };
    await provider.fetch(entry, counted);
    return calls;
  };

  {
    const getonbrd = (await import(pathToFileURL(join(ROOT, 'providers/getonbrd.mjs')).href)).default;
    const item = (id) => ({ attributes: { title: `Role ${id}`, remote: true }, links: { public_url: `https://www.getonbrd.com/jobs/role-${id}` } });
    const fullPage = (n) => ({ data: Array.from({ length: 100 }, (_, i) => item(`${n}-${i}`)) });
    let n = 0;
    const calls = await countRequests(getonbrd, { provider: 'getonbrd', categories: 'programming', max_pages: 3 }, {
      fetchJson: async () => { n += 1; return fullPage(n); },
      maxPages: 1,
    });
    if (calls === 1) pass('getonbrd reads one page for a probe');
    else fail(`getonbrd made ${calls} requests for a one-page probe`);
  }

  {
    const justjoin = (await import(pathToFileURL(join(ROOT, 'providers/justjoin.mjs')).href)).default;
    let n = 0;
    const calls = await countRequests(justjoin, { careers_url: 'https://justjoin.it/job-offers/all-locations', max_pages: 5 }, {
      fetchJson: async () => { n += 1; return { data: [{ slug: `acme-dev-${n}`, title: `Dev ${n}`, companyName: 'Acme' }], meta: { next: { cursor: n } } }; },
      maxPages: 1,
    });
    if (calls === 1) pass('justjoin reads one page for a probe');
    else fail(`justjoin made ${calls} requests for a one-page probe`);
  }

  {
    const nofluffjobs = (await import(pathToFileURL(join(ROOT, 'providers/nofluffjobs.mjs')).href)).default;
    let n = 0;
    const calls = await countRequests(nofluffjobs, { api: 'https://nofluffjobs.com/api/search/posting', max_pages: 5 }, {
      fetchJson: async () => { n += 1; return { postings: [{ title: `Job ${n}`, name: 'Acme', url: `acme-${n}` }], totalPages: 20 }; },
      maxPages: 1,
    });
    if (calls === 1) pass('nofluffjobs reads one page for a probe');
    else fail(`nofluffjobs made ${calls} requests for a one-page probe`);
  }
} catch (e) {
  fail(`page bound tests crashed: ${e.message}`);
}
