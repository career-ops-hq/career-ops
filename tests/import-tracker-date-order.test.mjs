import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../import-tracker.mjs';

function importDates(...dates) {
  const rows = dates.map((date, i) => [`Example ${i}`, 'Analyst', date]);
  return planImport([['Company', 'Title', 'Date Applied'], ...rows], {
    states: [], trackerRows: [], today: '2027-01-01', source: 'apps.csv',
  });
}

test('an impossible date does not change the order of other application dates', () => {
  const { entries } = importDates('03/04/2025', '29/02/2025');
  assert.equal(entries[0].date, '2025-03-04');
  assert.equal(entries[1].date, '2027-01-01');
  assert.ok(entries[1].undated);
});

test('only readable dates can establish conflicting date orders', () => {
  const { entries } = importDates('25/03/2025', '02/29/2025');
  assert.equal(entries[0].date, '2025-03-25');
  assert.ok(entries[1].undated);
  assert.throws(() => importDates('25/03/2025', '02/29/2024'), /mixes day\/month/);
});
