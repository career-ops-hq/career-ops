import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';
import { parsePostedAt } from '../providers/viterbit.mjs';

const HOUR_MS = 3600e3;
const DAY_MS = 24 * HOUR_MS;

test('a decimal posting age uses both sides of the separator', () => {
  assert.equal(relativeAgeMs('Posted 1.5 days ago'), 1.5 * DAY_MS);
  assert.equal(relativeAgeMs('vor 0,5 Stunden'), 0.5 * HOUR_MS);
  assert.equal(relativeAgeMs('1,25 ngày trước'), 1.25 * DAY_MS);
});

test('an ambiguous or malformed count does not fall back to its last digits', () => {
  assert.equal(relativeAgeMs('1,000 hours ago'), undefined);
  assert.equal(relativeAgeMs('1.2.3 days ago'), undefined);
});

test('Viterbit dates a fractional age from the full number', () => {
  const now = Date.UTC(2026, 11, 15, 6);
  assert.equal(parsePostedAt('Publicado hace 1,5 días', now), Date.UTC(2026, 11, 13));
});
