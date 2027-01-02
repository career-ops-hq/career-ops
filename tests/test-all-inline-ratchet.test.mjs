// tests/test-all-inline-ratchet.test.mjs — test-all.mjs's inline sections only shrink.
//
// test-all.mjs says new tests go in a file of their own under tests/, and its
// inline sections kept growing anyway, because nothing checked the rule. This
// counts the pass()/fail()/failIn() call sites between the INLINE SECTIONS
// markers and holds them to INLINE_CHECK_CEILING.
//
// A PR that adds an inline check fails here: put the check in its own
// tests/**/*.test.mjs file instead. A PR that moves checks out of test-all.mjs
// fails too, until it lowers the ceiling to the exact count, so the room it freed
// cannot be spent by the next PR.
//
// What it counts is call sites, not checks at run time. A check that loops over
// a table runs once per row but is one site here, so adding a row to an existing
// table is not caught. Adding a section, or a new assertion to an existing one, is.
// A call counts whatever whitespace or comments sit between the name and its
// parenthesis. The match reads raw text, not parsed code, so it can never hide
// a real call; the price is that a comment reading like one ("→ pass (no
// signal)") counts too, which only raises the baseline.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const INLINE_CHECK_CEILING = 1134;

const ROOT = join(import.meta.dirname, '..');
const BEGIN = /^\/\/ ── INLINE SECTIONS: BEGIN ─+$/gm;
const END = /^\/\/ ── INLINE SECTIONS: END ─+$/gm;
// The name, then any run of whitespace, /* block */ and // line comments, then `(`.
// Each alternative has one way to end (a block comment at its first */, a line
// comment at its newline), so a run of slashes and stars cannot backtrack.
// The whole pattern is a lookahead: each name is judged where it starts and the
// match consumes nothing, so a false start inside a string ("pass //") cannot
// swallow the real calls after it.
const CHECK_SITE = /\b(?=(?:pass|fail|failIn)(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)*\()/g;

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
  return runner.slice(begins[0].index, ends[0].index).match(CHECK_SITE)?.length ?? 0;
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
    "let n = 4; const half = n++ / 2; pass('after a division');",
    'const label = `${pass}${(1)}`;',
    "const note = \"pass //\"; pass('kept'); pass('hidden?');",
    '(0);',
    'bypass(x); warn(y); passed(z);',
    end,
    "fail('after the markers');",
  ].join('\n');
  assert.equal(countInlineCheckSites(runner), 10);
  assert.equal(countInlineCheckSites(runner.replace(end, `pass('new');\n${end}`)), 11);
  assert.throws(() => countInlineCheckSites(runner.replace(end, '')), /one INLINE SECTIONS: BEGIN marker and one END marker/);
});
