// tests/closing-soon-closing-markers.test.mjs — the closing-date phrasings a
// tracker's Notes actually use, not just "closes"/"deadline" (#8958).
//
// Run:  node --test tests/closing-soon-closing-markers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { extractClosingDates } = await import(pathToFileURL(join(ROOT, 'closing-soon.mjs')).href);

const TODAY = new Date('2026-12-10T00:00:00Z');
const dates = (text) => extractClosingDates(text, TODAY).dates.map((d) => d.date);
const unparsed = (text) => extractClosingDates(text, TODAY).unparsed.map((u) => u.reason);

test('a plural subject still reads: applications close on a date', () => {
  assert.deepEqual(dates('applications close 2027-01-05'), ['2027-01-05']);
  assert.deepEqual(dates('Postings close on 2026-12-20'), ['2026-12-20']);
  assert.deepEqual(dates('This one closes 2026-12-20 and the other close 2026-12-22'), ['2026-12-20', '2026-12-22']);
});

test('the same deadline written as last date, apply before, due by or open until', () => {
  assert.deepEqual(dates('last date to apply: 2026-12-20'), ['2026-12-20']);
  assert.deepEqual(dates('last date 2026-12-20'), ['2026-12-20']);
  assert.deepEqual(dates('apply before 2026-12-18'), ['2026-12-18']);
  assert.deepEqual(dates('due by 2026-12-22'), ['2026-12-22']);
  assert.deepEqual(dates('open until 2026-12-31'), ['2026-12-31']);
});

test('these phrasings read the same date forms the existing markers do', () => {
  assert.deepEqual(dates('applications close Jan 5, 2027'), ['2027-01-05']);
  assert.deepEqual(dates('last date to apply: Dec 20'), ['2026-12-20']);
  assert.deepEqual(dates('apply before Fri Dec 18, 2026'), ['2026-12-18']);
});

test('a bare close with no date after it is not a marker', () => {
  assert.deepEqual(dates('close the loop with the recruiter'), []);
  assert.deepEqual(unparsed('close the loop with the recruiter'), []);
});

test('a month word inside prose after a bare close is not a date', () => {
  assert.deepEqual(dates('close the loop, we may follow up'), []);
  assert.deepEqual(unparsed('close the loop, we may follow up'), []);
  // A day-first date is still a claim that cannot be read.
  assert.deepEqual(unparsed('close 4 Nov 2026'), ['unrecognized date format']);
});

test('a month-first date with an ordinal day is still a date claim', () => {
  // "close Nov 4th, 26" cannot be read, but it is a date, not prose: it belongs
  // in the unparsed list beside the day-first spelling.
  assert.deepEqual(unparsed('close Nov 4th, 26'), ['unrecognized date format']);
  assert.deepEqual(unparsed('close Nov 4, 26'), ['unrecognized date format']);
  assert.deepEqual(unparsed('close the loop, we may follow up'), []);
});

test('closed stays a past fact, not a closing date', () => {
  assert.deepEqual(dates('closed on 2026-12-01'), []);
});

test('the markers that were already read are unchanged', () => {
  assert.deepEqual(dates('closes 2026-12-15'), ['2026-12-15']);
  assert.deepEqual(dates('deadline Nov 4'), ['2026-11-04']);
  assert.deepEqual(dates('apply by 12/20/2026'), ['2026-12-20']);
  assert.deepEqual(unparsed('closes 20/12/2026'), ['not a valid MM/DD/YYYY date']);
});
