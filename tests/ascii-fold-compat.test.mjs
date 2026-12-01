// tests/ascii-fold-compat.test.mjs: compatibility characters fold to their
// ASCII letters instead of being deleted.
//
// Run:  node --test tests/ascii-fold-compat.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asciiFold } from '../lib/ascii-fold.mjs';

test('fullwidth Latin letters and digits fold to ASCII', () => {
  assert.equal(asciiFold('ＮＴＴ Ｄａｔａ'), 'ntt data');
  assert.equal(asciiFold('Ｓｏｎｙ１２３', { punctuation: 'delete' }), 'sony123');
});

test('ligatures fold to their letters', () => {
  assert.equal(asciiFold('Oﬃce'), 'office');
  assert.equal(asciiFold('Ĳssel'), 'ijssel');
});

test('canonical folding is unchanged', () => {
  assert.equal(asciiFold('Telefónica'), 'telefonica');
  assert.equal(asciiFold('Société Générale', { punctuation: 'delete' }), 'societe generale');
});
