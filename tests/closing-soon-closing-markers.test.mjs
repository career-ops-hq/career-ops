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

test('a colon after the lead-in word does not hide the date', () => {
  assert.deepEqual(dates('The application window is expected to close on: 12/25/2026'), ['2026-12-25']);
  assert.deepEqual(dates('Applications close on: December 25, 2026'), ['2026-12-25']);
  assert.deepEqual(dates('closes on: 2026-12-25'), ['2026-12-25']);
  assert.deepEqual(dates('Closing date is: Fri, Dec 25'), ['2026-12-25']);
  assert.deepEqual(dates('closes 2026-12-18 (extended to: 2026-12-25)'), ['2026-12-25']);
  // An ambiguous date is still reported, not dropped.
  assert.deepEqual(unparsed('expected to close on: 04/05/2027'), ['ambiguous MM/DD vs DD/MM']);
  assert.deepEqual(unparsed('close on: the shared call'), []);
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

// CodeRabbit on #8960: "last date" is ordinary prose too ("last date of
// contact"), and a false marker adds an unreadable entry that then keeps the
// capture's own deadline from being read - the failure the bare `close` rule
// already avoids.
test('a "last date" that is not a deadline is prose, not an unreadable marker', () => {
  assert.deepEqual(dates('last date of contact with the recruiter'), []);
  assert.deepEqual(unparsed('last date of contact with the recruiter'), []);
  assert.deepEqual(unparsed('last date of contact, the posting closes 2026-12-20'), []);
  assert.deepEqual(dates('last date of contact, the posting closes 2026-12-20'), ['2026-12-20']);
  // A deadline claim with no date is still reported.
  assert.deepEqual(unparsed('last date to apply'), ['no date after marker']);
  assert.deepEqual(unparsed('last date (to apply)'), ['no date after marker']);
  assert.deepEqual(unparsed('last date: TBD'), ['no date after marker']);
});

// CodeRabbit on #8960: the claim check took "4 Nov 2026" but not the same date
// written with "of", so an unreadable deadline was dropped instead of reported.
test('a day-first date written with "of" is still a claim that cannot be read', () => {
  assert.deepEqual(unparsed('close 4th of November 2026'), ['unrecognized date format']);
  assert.deepEqual(unparsed('close the loop, we may follow up'), []);
});

// santifer on #8960: "last date for applications: 2026-12-20" was recognised as a
// marker, but the text handed to the date reader still began with "for
// applications:", so the date after it was never read.
test('the continuation a marker consumes does not hide the date after it', () => {
  assert.deepEqual(dates('last date for applications: 2026-12-20'), ['2026-12-20']);
  assert.deepEqual(unparsed('last date for applications: 2026-12-20'), []);
  assert.deepEqual(dates('last date for submissions: Dec 20'), ['2026-12-20']);
  // The continuation a marker does not consume is stripped before the date is
  // read, so the bracketed and "to submit" forms read too (CodeRabbit on #8960).
  assert.deepEqual(dates('last date to submit 2026-12-20'), ['2026-12-20']);
  assert.deepEqual(dates('last date (to apply): 2026-12-20'), ['2026-12-20']);
  assert.deepEqual(unparsed('last date to submit'), ['no date after marker']);
  // Still a claim, with or without a date behind it.
  assert.deepEqual(unparsed('last date for applications'), ['no date after marker']);
  assert.deepEqual(unparsed('last date for entries 4 Nov 2026'), ['unrecognized date format']);
  assert.deepEqual(unparsed('last date of contact with the recruiter'), []);
});

// santifer on #8960: a number after a marker can be a quantity, not a date. Read
// as a date claim it becomes an unreadable entry, and an entry keeps the capture's
// own deadline from being read.
test('a numeric quantity after a marker is not a date claim', () => {
  assert.deepEqual(unparsed('open until 3 roles are filled'), []);
  assert.deepEqual(unparsed('due by 2 rounds of interviews'), []);
  assert.deepEqual(unparsed('close 3-4 positions'), []);
  assert.deepEqual(unparsed('close 2/3 of the roles'), []);
  // A genuine numeric date claim is still reported, the ambiguous ones included.
  assert.deepEqual(unparsed('closes 04/05/2026'), ['ambiguous MM/DD vs DD/MM']);
  // Two fields are a date claim too: the quantity exclusion is what keeps
  // "3-4 positions" out, not a narrower date shape (CodeRabbit on #8960).
  assert.deepEqual(unparsed('close 10/22'), ['unrecognized date format']);
  assert.deepEqual(dates('open until 2026-12-31'), ['2026-12-31']);
});
