import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hardMismatch } from '../jd-similarity.mjs';

test('"lead generation" is not read as the staff-level word lead', () => {
  assert.equal(hardMismatch('Lead Generation Specialist', 'Senior Marketing Manager'), false);
});

test('lead before a role word is still the staff level', () => {
  assert.equal(hardMismatch('Lead Engineer', 'Mid-level Engineer'), true);
  assert.equal(hardMismatch('Lead Engineer', 'Senior Engineer'), true);
});
