// beesite publishes PublicationStartDate as YYYY-MM-DD. parseBeesiteDate only
// range-checked day <= 31 and let Date.UTC roll 2026-02-31 into 3 March.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBeesiteDate } from '../../providers/beesite.mjs';

test('a YYYY-MM-DD posting date is read at UTC midnight', () => {
  assert.equal(parseBeesiteDate('2026-07-04'), Date.UTC(2026, 6, 4));
});

test('a leap day is accepted', () => {
  assert.equal(parseBeesiteDate('2024-02-29'), Date.UTC(2024, 1, 29));
});

test('impossible calendar dates are rejected instead of rolling over', () => {
  assert.equal(parseBeesiteDate('2026-02-31'), undefined);
  assert.equal(parseBeesiteDate('2026-04-31'), undefined);
  assert.equal(parseBeesiteDate('2025-02-29'), undefined);
  assert.equal(parseBeesiteDate('2026-13-01'), undefined);
});
