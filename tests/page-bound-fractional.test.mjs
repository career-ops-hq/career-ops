// tests/page-bound-fractional.test.mjs — resolvePageBound() returns the entry
// bound whenever ctx.maxPages is not a positive integer, so a caller passing a
// fractional probe bound (0.5) is ignored and the provider walks its full
// max_pages instead of the narrowest bound asked for. A positive fractional
// caller bound should be honoured (clamped to 1 page).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePageBound } from '../providers/_page-bound.mjs';

test('a positive fractional caller bound is honoured as one page', () => {
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: 0.5 }, { defaultMax: 30, cap: 30 }), 1);
});

test('an integer caller bound still wins over the entry bound', () => {
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: 1 }, { defaultMax: 30, cap: 30 }), 1);
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: 2 }, { defaultMax: 30, cap: 30 }), 2);
});

test('a non-positive or non-numeric caller bound is still ignored', () => {
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: 0 }, { defaultMax: 30, cap: 30 }), 5);
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: -1 }, { defaultMax: 30, cap: 30 }), 5);
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: '1' }, { defaultMax: 30, cap: 30 }), 5);
  assert.equal(resolvePageBound({ max_pages: 5 }, { maxPages: NaN }, { defaultMax: 30, cap: 30 }), 5);
});
