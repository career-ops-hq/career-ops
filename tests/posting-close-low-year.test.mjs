import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closesAtIso } from '../lib/posting-close.mjs';

test('closesAtIso keeps a close day whose year is below 100', () => {
  assert.equal(closesAtIso('0099-12-31T23:00:00Z'), '0099-12-31');
  assert.equal(closesAtIso('0024-02-29T12:00:00+02:00'), '0024-02-29');
  assert.equal(closesAtIso('0001-01-01T00:00:00-01:00'), '0001-01-01');
});

test('closesAtIso still applies the offset on ordinary dates', () => {
  assert.equal(closesAtIso('2026-01-01T00:30:00+01:00'), '2025-12-31');
  assert.equal(closesAtIso('0100-01-01T00:00:00Z'), '0100-01-01');
});

test('closesAtIso keeps year zero when no offset is applied', () => {
  assert.equal(closesAtIso('0000-01-01T00:00:00Z'), '0000-01-01');
});

test('closesAtIso drops a UTC year outside 0000-9999', () => {
  assert.equal(closesAtIso('0000-01-01T00:30:00+01:00'), '');
  assert.equal(closesAtIso('9999-12-31T23:30:00-01:00'), '');
});
