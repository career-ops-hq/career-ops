import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_LIMIT_MS, withinLinearBudget } from './helpers/linear-budget.mjs';

test('the linear-time budget tolerates a uniformly slow runner and rejects quadratic growth', () => {
  assert.equal(withinLinearBudget(80, 300), true);
  assert.equal(withinLinearBudget(1300, 4881), true);
  assert.equal(withinLinearBudget(3000, 9000), true);
  assert.equal(withinLinearBudget(300, 30000), false);
  assert.equal(withinLinearBudget(100, 5000), false);
});

test('fixed subprocess startup cost does not hide quadratic growth', () => {
  assert.equal(withinLinearBudget(550, 4300, 300), false);
  assert.equal(withinLinearBudget(550, 4300), true);
  assert.equal(withinLinearBudget(3300, 9300, 300), true);
});

test('the audit time limit lets a slow runner reach the ratio check', () => {
  assert.ok(AUDIT_LIMIT_MS > 9000, `limit ${AUDIT_LIMIT_MS}ms`);
});
