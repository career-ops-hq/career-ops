// tests/normalize-company-cjk-forms.test.mjs — Japanese legal forms must
// strip from company keys the way Latin legal suffixes do.
//
// normalizeCompanyName chain-strips Latin legal-entity suffixes ("Acme Inc."
// → "acme"), but CJK legal forms glue to the name with no separating space,
// so "株式会社ABC", "ABC株式会社" and "ABC（株）" produced three different
// keys — the same employer never matched across an invite and the tracker,
// and detect-reposts split one company's reposts into per-variant clusters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { normalizeCompanyName } = await import(pathToFileURL(join(ROOT, 'invite-match.mjs')).href);

test('Japanese legal forms strip as prefix, suffix, or both', () => {
  assert.equal(normalizeCompanyName('株式会社ABC'), 'abc');
  assert.equal(normalizeCompanyName('ABC株式会社'), 'abc');
  assert.equal(normalizeCompanyName('株式会社ABC株式会社'), 'abc');
  assert.equal(normalizeCompanyName('合同会社グローベックス'), 'グローベックス');
  assert.equal(normalizeCompanyName('有限会社山田商店'), '山田商店');
  assert.equal(normalizeCompanyName('合資会社田中'), '田中');
  assert.equal(normalizeCompanyName('合名会社鈴木'), '鈴木');
});

test('the parenthesized short form still strips', () => {
  assert.equal(normalizeCompanyName('ABC（株）'), 'abc');
  assert.equal(normalizeCompanyName('ABC(株)'), 'abc');
});

test('Latin suffix behaviour is unchanged', () => {
  assert.equal(normalizeCompanyName('Acme Inc.'), 'acme');
  assert.equal(normalizeCompanyName('Acme Technologies Inc.'), 'acme');
  assert.equal(normalizeCompanyName('Muster GmbH'), 'muster');
});

test('the same employer matches across quoted forms', () => {
  const key = normalizeCompanyName('ABC');
  for (const variant of ['株式会社ABC', 'ABC株式会社', 'ABC（株）', 'ABC Corp', 'abc']) {
    assert.equal(normalizeCompanyName(variant), key, variant);
  }
});

test('a legal form inside a name is part of the name, not stripped', () => {
  // Only the two ends strip. "Foo 株式会社 Bar" used to collapse to "foo bar".
  assert.equal(normalizeCompanyName('Foo 株式会社 Bar'), 'foo 株式会社 bar');
  assert.notEqual(normalizeCompanyName('Foo 株式会社 Bar'), normalizeCompanyName('Foo Bar'));
  assert.equal(normalizeCompanyName('Foo合同会社Bar'), 'foo合同会社bar');
  // Ends still strip, spaced or glued.
  assert.equal(normalizeCompanyName('株式会社 ABC'), 'abc');
  assert.equal(normalizeCompanyName('ABC 株式会社'), 'abc');
});

test('mixed CJK and Latin end forms strip together', () => {
  assert.equal(normalizeCompanyName('Acme 株式会社 Inc'), 'acme');
  assert.equal(normalizeCompanyName('株式会社ABC Co'), 'abc');
  assert.equal(normalizeCompanyName('Acme Inc 株式会社'), 'acme');
});
