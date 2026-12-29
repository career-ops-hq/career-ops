import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRealDate } from '../lib/output-names.mjs';

test('isRealDate accepts real dates whose year is below 100', () => {
  assert.equal(isRealDate('0001-01-01'), true);
  assert.equal(isRealDate('0099-12-31'), true);
  assert.equal(isRealDate('0024-02-29'), true);
});

test('isRealDate still rejects impossible dates', () => {
  assert.equal(isRealDate('0099-02-30'), false);
  assert.equal(isRealDate('0023-02-29'), false);
  assert.equal(isRealDate('2026-02-30'), false);
  assert.equal(isRealDate('2026-01-01'), true);
});
