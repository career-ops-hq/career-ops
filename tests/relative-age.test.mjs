import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';

test('Swedish folded year reads as one year', () => {
  assert.equal(relativeAgeMs('ett år sedan'), 365 * 24 * 60 * 60 * 1000);
  assert.equal(relativeAgeMs('2 år sedan'), 2 * 365 * 24 * 60 * 60 * 1000);
});

test('an invalid article pair does not swallow the real one', () => {
  assert.equal(relativeAgeMs('il y a un jour'), 24 * 60 * 60 * 1000);
  assert.equal(relativeAgeMs('il y a 3 jours'), 3 * 24 * 60 * 60 * 1000);
});

test('French avant-hier means two days and hier means one', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(relativeAgeMs('avant-hier'), 2 * day);
  assert.equal(relativeAgeMs('Publié avant-hier'), 2 * day);
  assert.equal(relativeAgeMs('hier'), day);
});
