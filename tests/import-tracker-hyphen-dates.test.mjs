import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport, readSourceDate } from '../import-tracker.mjs';

function importDates(...dates) {
  const rows = dates.map((date, i) => [`Example ${i}`, 'Analyst', date]);
  return planImport([['Company', 'Title', 'Date Applied'], ...rows], {
    states: [], trackerRows: [], today: '2027-01-01', source: 'apps.csv',
  });
}

test('hyphenated dates keep the application date instead of the import day', () => {
  const { entries } = importDates('03-07-2026', '17-11-2026');
  assert.deepEqual(entries.map((e) => e.date), ['2026-07-03', '2026-11-17']);
  assert.ok(entries.every((e) => !e.undated));
});

test('hyphenated dates that fit both orders follow the slash date rules', () => {
  const plan = importDates('03-07-2026');
  assert.equal(plan.entries[0].date, '2026-03-07');
  assert.equal(plan.slashDates, true, 'the preview says how the dates are read and names --day-first');
  assert.throws(() => importDates('17-11-2026', '11/25/2026'), /mixes day\/month/);
});

test('a hyphenated date with a two-digit year stays unread, because it can be year first', () => {
  assert.equal(readSourceDate('26-07-03', false), null);
  assert.equal(readSourceDate('26-07-03', true), null);
  assert.equal(readSourceDate('31-02-2026', true), null);
});
