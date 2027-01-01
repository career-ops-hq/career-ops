import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closesAtIso } from '../lib/posting-close.mjs';

test('an offset beyond +14:00 is not a real instant', () => {
  assert.equal(closesAtIso('2026-11-11T00:30:00+14:30'), '');
  assert.equal(closesAtIso('2026-11-11T00:30:00-14:30'), '');
  assert.equal(closesAtIso('2026-11-11T00:30:00+1459'), '');
});

test('+14:00 and offsets inside the limit still convert to the UTC day', () => {
  assert.equal(closesAtIso('2026-11-11T00:30:00+14:00'), '2026-11-10');
  assert.equal(closesAtIso('2026-11-11T23:30:00-14:00'), '2026-11-12');
  assert.equal(closesAtIso('2026-11-11T00:30:00+13:59'), '2026-11-10');
});
