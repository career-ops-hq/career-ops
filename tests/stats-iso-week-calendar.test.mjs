import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoWeek, computeScanStats } from '../stats.mjs';

test('isoWeek returns null for an impossible calendar date instead of rolling it over', () => {
  assert.equal(isoWeek('2026-02-30'), null);
  assert.equal(isoWeek('2026-02-29'), null); // 2026 is not a leap year
  assert.equal(isoWeek('2026-04-31'), null);
  assert.equal(isoWeek('2026-13-01'), null);
});

test('isoWeek keeps valid dates, leap days and ISO year boundaries', () => {
  assert.equal(isoWeek('2024-02-29'), '2024-W09');
  assert.equal(isoWeek('2026-01-01'), '2026-W01');
  assert.equal(isoWeek('2027-01-01'), '2026-W53');
  assert.equal(isoWeek('2027-01-04'), '2027-W01');
});

test('computeScanStats does not bucket an added row dated with an impossible day', () => {
  const content = [
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus',
    'https://example.com/jobs/1\t2026-02-30\tgreenhouse\tBackend Engineer\tAcme\tadded',
  ].join('\n');
  const stats = computeScanStats(content);
  assert.deepEqual(stats.addedPerWeek, []);
  assert.equal(stats.added, 1);
});
