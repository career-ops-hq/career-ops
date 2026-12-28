// tests/title-filter-keywords.test.mjs — how one title_filter keyword matches a
// title: short acronyms as whole words, everything else as a substring, and
// " + " as "every term, in any order" on the positive side only (#2544).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTitleFilter, compileKeyword, matchedTitleKeywords } from '../scan.mjs';

/** One assertion per [title, expected] pair, so a failure names the title. */
function check(titleFilter, cases) {
  const filter = buildTitleFilter(titleFilter);
  for (const [title, expected] of cases) assert.equal(filter(title), expected, title);
}

test('a two or three letter positive keyword matches only as a whole word', () => {
  check({ positive: ['coo'] }, [
    ['Chief Operating Officer (COO)', true],
    ['Sales Coordinator', false],
  ]);
  assert.equal(compileKeyword('cfo')('group cfo, emea'), true);
  assert.equal(compileKeyword('cfo')('cfom'), false);
});

test('a two or three letter negative keyword rejects only the whole word', () => {
  check({ positive: [], negative: ['coo'] }, [
    ['Marketing Coordinator', true],
    ['Group COO', false],
  ]);
});

test('a multi-word keyword matches as a substring, in the order written', () => {
  check({ positive: ['head of'] }, [['Head of Finance & Strategy', true]]);
  check({ positive: ['engineering manager'], negative: ['intern'] }, [
    ['Engineering Manager, Payments', true],
    ['Engineering Manager Intern', false],
    ['Manager, Engineering', false],
  ]);
});

test('an AND-group matches every separator and word order, and needs all its terms', () => {
  check({ positive: ['director + engineering', 'vp + engineering'] }, [
    ['Director - Software Engineering', true],
    ['Director Engineering (Mobile Platform)', true],
    ['Senior Director, Platform Engineering', true],
    ['Director of Engineering', true],
    ['VP, Software Engineering', true],
    ['Engineering Director', true],
    ['Director of Sales', false],
    ['Software Engineer', false],
  ]);
});

test('a short term inside an AND-group is still a whole word', () => {
  check({ positive: ['vp + engineering'] }, [
    ['VP, Engineering', true],
    ['Revamp Engineering Process', false],
    ['MVP Engineering Lead', false],
  ]);
});

test('"C++" is one keyword: the group separator needs spaces around it', () => {
  check({ positive: ['c++'] }, [
    ['C++ Developer', true],
    ['Account Executive', false], // has a "c", which a split at "+" would leave
  ]);
});

test('" + " in a negative entry is literal text, not a group', () => {
  check({ positive: [], negative: ['foo + bar'] }, [
    ['Foo Bar Engineer', true],
    ['Widget foo + bar Lead', false],
  ]);
});

test('matchedTitleKeywords reports an AND-group as portals.yml writes it', () => {
  assert.deepEqual(
    matchedTitleKeywords('Senior Director, Platform Engineering', { positive: ['director + engineering'] }),
    ['director + engineering'],
  );
});

test('null, numeric, empty and whitespace-only entries are ignored', () => {
  check({ positive: ['cfo', null, 123, '', 'head of'] }, [
    ['Group CFO', true],
    ['Marketing Coordinator', false],
  ]);
  // Compiled as a keyword, a run of spaces would reject any title holding one.
  check({ positive: [], negative: ['   '] }, [['Senior   Engineer', true]]);
});
