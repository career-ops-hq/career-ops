import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSyncReport, compareLifecycle } from '../tracker-sync-check.mjs';

test('unknown and terminal statuses have no lifecycle order in either direction', () => {
  const incomparable = { comparable: false, cmp: 0 };
  assert.deepEqual(compareLifecycle('waiting-on-client', 'rejected'), incomparable);
  assert.deepEqual(compareLifecycle('rejected', 'waiting-on-client'), incomparable);
});

test('identical unknown statuses agree without needing a lifecycle order', () => {
  assert.deepEqual(compareLifecycle('waiting-on-client', 'waiting-on-client'), { comparable: true, cmp: 0 });
});

test('a terminal interview outcome leaves an unknown tracker status for manual review', () => {
  const tracker = [{
    num: 101, company: 'Example Company', role: 'Engineer', status: 'Waiting on Client', lineNum: 5,
  }];
  const interview = [{
    row: { Company: 'Example Company', Role: 'Engineer', Status: 'Rejected', Notes: '#101 in tracker' },
    lineNum: 9,
  }];
  const report = buildSyncReport(tracker, interview, { blameFn: () => '2026-01-01T00:00:00.000Z' });
  assert.equal(report.summary.tier1, 0);
  assert.equal(report.summary.tier2, 1);
  assert.equal(report.mismatches[0].resolution, 'needs-review-tier2');
  assert.equal(report.mismatches[0].suggestedStatus, undefined);
  assert.equal(report.mismatches[0].applicationsLastModified, '2026-01-01T00:00:00.000Z');
});
