// The suites whose own work is slow get a multiple of the node:test budget;
// every other suite keeps the default.
// Run: node --test tests/node-test-budget.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SCRIPT_TIMEOUT_MS, NODE_TEST_BUDGET_FACTOR, nodeTestBudgetMs } from './helpers.mjs';

const base = DEFAULT_SCRIPT_TIMEOUT_MS * NODE_TEST_BUDGET_FACTOR;

test('scan-career-ops-index, about 60 s alone, gets three times the budget', () => {
  assert.equal(nodeTestBudgetMs('tests/scan-career-ops-index.test.mjs'), base * 3);
  assert.equal(nodeTestBudgetMs('tests\\scan-career-ops-index.test.mjs'), base * 3);
});

test('a suite not named keeps the default budget', () => {
  assert.equal(nodeTestBudgetMs('tests/scan.test.mjs'), base);
});
