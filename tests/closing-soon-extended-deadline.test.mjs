// tests/closing-soon-extended-deadline.test.mjs — a note that says the deadline
// moved names the date it no longer closes on and the date it does.
//
// On main, "closes 2026-10-22 (extended to 2026-11-05)" read 2026-10-22, so on
// 2026-10-25 the row was reported as 3 days overdue while the posting was open
// until 2026-11-05: the report told the user a live posting had closed.
// liveness-core already reads an extended deadline (EXTENDED_DEADLINE in
// liveness-core.mjs); closing-soon now reads it the same way.
//
// Run: node --test tests/closing-soon-extended-deadline.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { extractClosingDates, computeClosingSoon } = await import(pathToFileURL(join(ROOT, 'closing-soon.mjs')).href);

const TODAY = new Date('2026-10-17T00:00:00Z');
const dates = (text, today = TODAY) => extractClosingDates(text, today).dates.map(d => d.date);

test('an extended deadline is read at the announced date', () => {
  assert.deepEqual(dates('closes 2026-10-22 (extended to 2026-11-05)'), ['2026-11-05']);
  assert.deepEqual(dates('deadline 2026-10-22, extended to 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('closing date 2026-10-22; extension to 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('deadline Nov 4, 2026 (postponed until Nov 20, 2026)'), ['2026-11-20']);
  assert.deepEqual(dates('apply by 2026-10-22 (new closing date: 2026-11-05)'), ['2026-11-05']);
});

test('an extension with no earlier date is still a deadline, not an unparsed claim', () => {
  const r = extractClosingDates('deadline extended to 2026-11-05', TODAY);
  assert.deepEqual(r.dates.map(d => d.date), ['2026-11-05']);
  assert.deepEqual(r.unparsed, []);
});

test('the old date is not read as a second deadline', () => {
  assert.deepEqual(dates('closes 2026-10-22; deadline extended to 2026-11-05'), ['2026-11-05']);
});

test('a note that names the old date, or no extension at all, keeps the stated date', () => {
  assert.deepEqual(dates('closes 2026-10-22 (was 2026-10-01)'), ['2026-10-22']);
  assert.deepEqual(dates('deadline Nov 4, 2026 (extended from Oct 21)'), ['2026-11-04']);
  assert.deepEqual(dates('closes 2026-10-22; no extension'), ['2026-10-22']);
  assert.deepEqual(dates('closes 2026-10-22 (extension announced)'), ['2026-10-22']);
});

test('an extension announced without a date leaves the stated date standing', () => {
  assert.deepEqual(dates('closes 2026-10-22 (extension to be confirmed)'), ['2026-10-22']);
});

const TRACKER = (notes) => [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  `| 1 | 2026-10-10 | Acme | Engineer | 4/5 | Evaluated | - | - | ${notes} |`,
].join('\n');

const report = (notes, today) => computeClosingSoon(TRACKER(notes), { today, within: 7, statuses: ['Evaluated'] });

test('a row whose posting was extended is not reported as overdue', () => {
  const after = report('closes 2026-10-22 (extended to 2026-11-05)', new Date('2026-10-25T00:00:00Z'));
  assert.deepEqual(after.overdue, []);
  assert.deepEqual(after.closingSoon, []);
  // The same row on main is overdue by 3 days.
  const before = report('closes 2026-10-22', new Date('2026-10-25T00:00:00Z'));
  assert.equal(before.overdue.length, 1);
});

test('the extended date is the one the closing-soon report shows', () => {
  const r = report('closes 2026-10-22 (extended to 2026-11-05)', new Date('2026-11-01T00:00:00Z'));
  assert.equal(r.closingSoon.length, 1);
  assert.equal(r.closingSoon[0].closes, '2026-11-05');
  assert.equal(r.closingSoon[0].daysLeft, 4);
});

test('"now closes" is the same announcement as "extended to"', () => {
  assert.deepEqual(dates('closes 2026-10-22, now closes 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22, now closes on Nov 5'), ['2026-11-05']);
});

test('an announcement about something else does not move the deadline', () => {
  // CodeRabbit on #9676: a rescheduled interview in the next sentence is not
  // this posting's closing date, and neither is a start date.
  assert.deepEqual(dates('closes 2026-10-22. Interview rescheduled to 2026-11-05'), ['2026-10-22']);
  assert.deepEqual(dates('closes 2026-10-22 (start date extended to 2026-11-05)'), ['2026-10-22']);
});

test('a note that denies an extension keeps the stated date', () => {
  // CodeRabbit on #9676: "no extension to <date>" started at "extension".
  assert.deepEqual(dates('closes 2026-10-22 (no extension to 2026-11-05)'), ['2026-10-22']);
  assert.deepEqual(dates('closes 2026-10-22 (not extended to 2026-11-05)'), ['2026-10-22']);
});

test('a requested extension is not a granted one', () => {
  assert.deepEqual(dates('closes 2026-10-22 (extension requested to 2026-11-05)'), ['2026-10-22']);
});

test('a period inside the date, or a new sentence, does not hide a real extension', () => {
  // "Nov." carries a period inside the date itself.
  assert.deepEqual(dates('closes Nov. 5, extended to Dec. 3'), ['2026-12-03']);
  // The announcement as its own sentence is the same announcement.
  assert.deepEqual(dates('closes 2026-10-22. Deadline extended to 2026-11-05.'), ['2026-11-05']);
});

test('a confirmed extension made as requested still moves the deadline', () => {
  // CodeRabbit on #9676: "as requested" reports the move that was asked for; it
  // does not ask for one.
  assert.deepEqual(dates('closes 2026-10-22 (as requested, deadline extended to 2026-11-05)'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22 (as requested)'), ['2026-10-22']);
});

test('a cross-sentence announcement has to name what it moved', () => {
  // CodeRabbit on #9676: "Training extended to" in the next sentence is not this
  // posting's closing date.
  assert.deepEqual(dates('closes 2026-10-22. Training extended to 2026-11-05'), ['2026-10-22']);
  assert.deepEqual(dates('closes 2026-10-22. Deadline extended to 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22. It has been extended to 2026-11-05'), ['2026-11-05']);
});

test('a passive request for a move is still a request', () => {
  // CodeRabbit on #9676: `requested to be extended` asks for the move.
  assert.deepEqual(dates('closes 2026-10-22 (requested to be extended to 2026-11-05)'), ['2026-10-22']);
});

test('a weekday abbreviation is no sentence break', () => {
  // CodeRabbit on #9676: "Thu." carries a period that ends no sentence.
  assert.deepEqual(dates('closes Thu. Oct 22, 2026 (extended to 2026-11-05)'), ['2026-11-05']);
});

test('a request in an earlier clause does not block a later confirmed move', () => {
  // CodeRabbit on #9676: only the clause holding the cue decides whether the
  // announcement asks for a move or reports one.
  assert.deepEqual(dates('closes 2026-10-22; requested an extension; deadline extended to 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22. Requested an extension. Deadline extended to 2026-11-05.'), ['2026-11-05']);
});

test('a cue that carries the subject is read with its own sentence', () => {
  // CodeRabbit on #9676: "Now closes" and "New deadline:" hold the subject the
  // cue consumed, so the sentence before them is not empty.
  assert.deepEqual(dates('closes 2026-10-22. Now closes 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22. New deadline: 2026-11-05'), ['2026-11-05']);
});
