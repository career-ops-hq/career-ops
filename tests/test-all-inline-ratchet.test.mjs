// tests/test-all-inline-ratchet.test.mjs — test-all.mjs's inline sections only shrink.
//
// test-all.mjs says new tests go in a file of their own under tests/, and its
// inline sections kept growing anyway, because nothing checked the rule. This
// counts the pass()/fail()/failIn() call sites between the INLINE SECTIONS
// markers and holds them to INLINE_CHECK_CEILING.
//
// A PR that adds an inline check fails here: put the check in its own
// tests/**/*.test.mjs file instead. A PR that moves checks out of test-all.mjs
// fails too, until it lowers the ceiling to the new count, so the room it freed
// cannot be spent by the next PR.
//
// What it counts is call sites, not checks at run time. A check that loops over
// a table runs once per row but is one site here, so adding a row to an existing
// table is not caught. Adding a section, or a new assertion to an existing one, is.
// It reads code only: a name in a string or a comment ("→ pass (no signal)")
// is not a call, and a call is one whatever whitespace or comments sit between
// the name and its parenthesis.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codeMask } from './helpers.mjs';

const INLINE_CHECK_CEILING = 2694;

const ROOT = join(import.meta.dirname, '..');
const BEGIN = /^\/\/ ── INLINE SECTIONS: BEGIN ─+$/gm;
const END = /^\/\/ ── INLINE SECTIONS: END ─+$/gm;
const CHECK_NAME = /\b(?:pass|fail|failIn)\b/g;

/**
 * The pass()/fail()/failIn() call sites between test-all.mjs's markers.
 *
 * @param {string} runner - test-all.mjs's text.
 * @returns {number}
 */
function countInlineCheckSites(runner) {
  const begins = [...runner.matchAll(BEGIN)];
  const ends = [...runner.matchAll(END)];
  if (begins.length !== 1 || ends.length !== 1 || begins[0].index > ends[0].index) {
    throw new Error(`test-all.mjs must carry one INLINE SECTIONS: BEGIN marker and one END marker after it (found ${begins.length} and ${ends.length})`);
  }
  const region = runner.slice(begins[0].index, ends[0].index);
  const isCode = codeMask(region);
  let sites = 0;
  for (const name of region.matchAll(CHECK_NAME)) {
    if (!isCode[name.index]) continue;
    // Step over whitespace and comments to the next code character.
    let next = name.index + name[0].length;
    while (next < region.length && (!isCode[next] || /\s/.test(region[next]))) next++;
    if (region[next] === '(') sites++;
  }
  return sites;
}

test('test-all.mjs gains no inline checks (F218)', () => {
  const runner = readFileSync(join(ROOT, 'test-all.mjs'), 'utf8');
  const sites = countInlineCheckSites(runner);
  assert.ok(
    sites <= INLINE_CHECK_CEILING,
    `test-all.mjs's inline sections have ${sites} pass()/fail()/failIn() call sites, above the ceiling of ${INLINE_CHECK_CEILING}. `
      + 'New checks go in a file of their own under tests/ (tests/**/*.test.mjs is auto-discovered), not in test-all.mjs.',
  );
  assert.ok(
    sites >= INLINE_CHECK_CEILING,
    `test-all.mjs's inline sections are down to ${sites} pass()/fail()/failIn() call sites. `
      + `Lower INLINE_CHECK_CEILING in tests/test-all-inline-ratchet.test.mjs from ${INLINE_CHECK_CEILING} to ${sites}.`,
  );
});

test('the count sees a new check site and ignores code outside the markers', () => {
  const begin = `// ── INLINE SECTIONS: BEGIN ${'─'.repeat(10)}`;
  const end = `// ── INLINE SECTIONS: END ${'─'.repeat(10)}`;
  const runner = [
    "pass('before the markers');",
    begin,
    "if (ok) pass('a'); else fail('b');",
    "failIn('section', 'c');",
    "pass ('spaced');",
    "fail\n  ('split across lines');",
    "failIn /* why */ ('commented', 'd');",
    "// pass (a comment, not a call)",
    "const label = 'fail(in a string)';",
    'bypass(x); warn(y); passed(z);',
    end,
    "fail('after the markers');",
  ].join('\n');
  assert.equal(countInlineCheckSites(runner), 6);
  assert.equal(countInlineCheckSites(runner.replace(end, `pass('new');\n${end}`)), 7);
  assert.throws(() => countInlineCheckSites(runner.replace(end, '')), /one INLINE SECTIONS: BEGIN marker and one END marker/);
});
