// tests/scan-cooldown-filter.test.mjs — when a re-apply cooldown holds a posting
// back, and when it lets go. Which titles count as the same role:
// tests/scan-cooldown-titles.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { addDays, buildCooldownFilter, shouldDedupScanHistoryRow } from '../scan.mjs';

const WINDOWS = {
  CompanyA: {
    same_role_days: 180,
    cross_role_bucket: 'all_EM_roles',
    applied_to: ['Senior Software Engineer'],
    last_apply_date: '2026-06-01', // held until 2026-11-28
  },
};
const SAME_ROLE = { company: 'Company A', title: 'Senior Software Engineer' };
const check = (today, job) => buildCooldownFilter(WINDOWS, today)(job);

test('addDays crosses month ends in UTC', () => {
  assert.equal(addDays('2026-06-24', 180), '2026-12-21');
});

test('an open window holds back the role applied to and its cross-role bucket', () => {
  assert.deepEqual(check('2026-06-15', SAME_ROLE), {
    skip: true,
    reason: 'cooldown:CompanyA:2026-11-28',
    cooldownUntil: '2026-11-28',
  });
  assert.equal(check('2026-06-15', { company: 'CompanyA Corp', title: 'Lead Senior Software Engineer' }).skip, true);
  assert.equal(check('2026-06-15', { company: 'Company A', title: 'Engineering Manager' }).skip, true);
  assert.equal(check('2026-06-15', { company: 'Company A', title: 'Staff QA Engineer' }).skip, false);
});

test('the window ends on its last day', () => {
  assert.equal(check('2026-11-27', SAME_ROLE).skip, true);
  assert.equal(check('2026-11-28', SAME_ROLE).skip, false);
  assert.equal(check('2026-12-01', SAME_ROLE).skip, false);
});

test('a company whose name only starts the same is not held back', () => {
  assert.equal(check('2026-06-15', { company: 'CompanyAlpha', title: 'Senior Software Engineer' }).skip, false);
});

test('a cooldown row in the scan history pins its URL until the date it names', () => {
  const row = { firstSeen: '2026-06-24', status: 'cooldown:CompanyA:2026-12-21' };
  assert.equal(shouldDedupScanHistoryRow(row, { today: '2026-06-25' }), true);
  assert.equal(shouldDedupScanHistoryRow(row, { today: '2026-12-21' }), false);
  assert.equal(shouldDedupScanHistoryRow(row, { today: '2026-12-22' }), false);
});
