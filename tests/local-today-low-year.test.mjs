import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localToday } from '../lib/local-today.mjs';

test('localToday formats years below 1000 with four digits', () => {
  assert.equal(localToday(new Date('0099-01-02T12:00:00')), '0099-01-02');
  assert.equal(localToday(new Date('0009-03-04T12:00:00')), '0009-03-04');
});

test('localToday keeps ordinary four-digit years', () => {
  assert.equal(localToday(new Date('2026-11-29T12:00:00')), '2026-11-29');
});
