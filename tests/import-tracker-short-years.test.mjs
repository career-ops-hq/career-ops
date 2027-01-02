import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport, readSourceDate } from '../import-tracker.mjs';

function importDates(...dates) {
  const rows = dates.map((date, i) => [`Example ${i}`, 'Analyst', date]);
  return planImport([['Company', 'Title', 'Date Applied'], ...rows], {
    states: [], trackerRows: [], today: '2027-01-01', source: 'apps.csv',
  });
}

test('spreadsheet short dates keep the application date instead of the import day', () => {
  const { entries } = importDates('11/3/26', '11/17/26', '11/17/2026');
  assert.deepEqual(entries.map((e) => e.date), ['2026-11-03', '2026-11-17', '2026-11-17']);
  assert.ok(entries.every((e) => !e.undated));
});

test('a short date can establish the order for the entire column', () => {
  const { entries } = importDates('03/11/2026', '17/11/26');
  assert.deepEqual(entries.map((e) => e.date), ['2026-11-03', '2026-11-17']);
  assert.equal(importDates('05.11.26').entries[0].date, '2026-11-05');
  assert.throws(() => importDates('17/11/26', '11/17/2026'), /mixes day\/month/);
});

test('two-digit years use 20YY and still go through calendar validation', () => {
  assert.equal(readSourceDate('2/29/00', false), '2000-02-29');
  assert.equal(readSourceDate('12/31/99 09:15', false), '2099-12-31');
  assert.equal(readSourceDate('2/29/23', false), null);
  assert.equal(readSourceDate('11/3/026', false), null);
});
