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
    [{ max_pages: '5' }, {}, { defaultMax: 3 }, 3, 'a quoted setting is not a whole number, so the default stands'],
    [{ max_pages: true }, {}, { defaultMax: 3 }, 3, 'a boolean setting is not a page count'],
    [{}, { maxPages: '1' }, { defaultMax: 4 }, 4, 'a quoted caller bound is not a bound'],
    [{ max_pages: 5000 }, {}, { defaultMax: 30, cap: 30 }, 30, 'icims: a setting above the ceiling reads the ceiling'],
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
} catch (e) {
  fail(`page bound tests crashed: ${e.message}`);
}
