// A space-grouped thousands count ("1 000 jours", French typography) must be
// left unread like the comma/dot grouped spellings, not read as its tail "000".
//
// Run:  node --test tests/relative-age-space-grouped-count.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';

test('a space-grouped thousands count is left unread rather than read as its tail', () => {
  assert.equal(relativeAgeMs('1 000 days ago'), undefined);
  assert.equal(relativeAgeMs('il y a 1 000 jours'), undefined);
  assert.equal(relativeAgeMs('Posted 12 500 hours ago'), undefined);
});

test('an ungrouped count next to words still reads as its age', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(relativeAgeMs('posted 3 days ago'), 3 * day);
  assert.equal(relativeAgeMs('il y a 3 jours'), 3 * day);
});
