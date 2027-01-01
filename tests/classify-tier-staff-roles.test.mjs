// tests/classify-tier-staff-roles.test.mjs — in accounting, law, healthcare,
// and hospitality, "staff" names a regular employee rather than the senior
// engineering band (#10485).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

test('non-tech staff titles fall back to mid instead of senior', () => {
  for (const title of [
    'Staff Accountant',
    'Staff Accountants',
    'Staff-Accountant',
    'Staff Attorney',
    'Staff Nurse',
    'Staff Nurse Practitioner',
    'Staff Pharmacist',
    'Staff Cook',
  ]) {
    assert.equal(classifyTier(title), 'mid', title);
  }
});

test('words starting with staff stay mid', () => {
  for (const title of ['Staffer', 'Staffing Specialist']) {
    assert.equal(classifyTier(title), 'mid', title);
  }
});

test('explicit level and program markers still win on non-tech staff titles', () => {
  assert.equal(classifyTier('Staff Accountant I'), 'entry');
  assert.equal(classifyTier('Accountant I'), 'entry');
  assert.equal(classifyTier('Junior Staff Accountant'), 'entry');
  assert.equal(classifyTier('Jnr Staff Accountant'), 'entry');
  assert.equal(classifyTier('Intern Program Staff Accountant'), 'intern');
});

test('senior staff and leadership titles stay senior', () => {
  for (const title of [
    'Staff Software Engineer',
    'Staff Engineer',
    'Senior Staff Accountant',
    'Lead Staff Accountant',
    'Chief of Staff',
    'Intern Program Staff Engineer',
  ]) {
    assert.equal(classifyTier(title), 'senior', title);
  }
});
