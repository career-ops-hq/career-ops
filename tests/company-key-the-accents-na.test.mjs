// A leading "The", Latin-1 accents, and a trailing "N.A." did not fold into the
// company key, so the same employer written two ways stayed two employers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCompany, companiesMatchIgnoringCorporateForm } from '../tracker-utils.mjs';
import { normalizeCompanyName } from '../invite-match.mjs';

const joined = [
  ['The Acme Co', 'Acme'],
  ['Café Acme', 'Cafe Acme'],
  ['Acme Bank, N.A.', 'Acme Bank'],
];

for (const [a, b] of joined) {
  test(`${a} joins ${b}`, () => {
    assert.equal(normalizeCompanyName(a), normalizeCompanyName(b));
    const exact = normalizeCompany(a) === normalizeCompany(b);
    assert.ok(exact || companiesMatchIgnoringCorporateForm(a, b), 'neither key tier joins the pair');
  });
}

test('The Acme Co matches Acme through the corporate-form rule', () => {
  assert.ok(companiesMatchIgnoringCorporateForm('The Acme Co', 'Acme'));
});

test('pairs that matched before still match', () => {
  assert.ok(companiesMatchIgnoringCorporateForm('Acme, Inc.', 'Acme'));
  assert.equal(normalizeCompanyName('ACME'), normalizeCompanyName('Acme Corporation'));
  assert.equal(normalizeCompanyName('Acme & Sons'), normalizeCompanyName('Acme and Sons'));
});

test('names that differ stay distinct', () => {
  assert.notEqual(normalizeCompany('Żubr'), normalizeCompany('Zubr'));
  assert.notEqual(normalizeCompany('Škoda'), normalizeCompany('Koda'));
  assert.notEqual(normalizeCompany('The Acme'), normalizeCompany('Acme Robotics'));
  assert.notEqual(normalizeCompanyName('Acme Bank, N.A.'), normalizeCompanyName('Acme Robotics'));
  assert.equal(normalizeCompany('The'), normalizeCompany('the'));
  assert.notEqual(normalizeCompany('The'), '');
});

test('an undotted N.A. folds like the dotted form', () => {
  assert.equal(normalizeCompany('Acme Bank NA'), normalizeCompany('Acme Bank, N.A.'));
});

test('a padded leading The folds like the trimmed form', () => {
  assert.equal(normalizeCompany(' The Acme'), normalizeCompany('The Acme'));
  assert.notEqual(normalizeCompany(' The'), '');
});

test('a leading The followed by punctuation folds like one followed by a space', () => {
  assert.equal(normalizeCompany('The-Acme'), normalizeCompany('The Acme'));
  assert.equal(normalizeCompany('The, Acme'), normalizeCompany('Acme'));
  assert.notEqual(normalizeCompany('Theatre Co'), normalizeCompany('atre co'));
});

test('an undotted NA folds only after a bank-style name', () => {
  assert.notEqual(normalizeCompany('Groupe NA'), normalizeCompany('Groupe'));
  assert.equal(normalizeCompany('Acme Trust NA'), normalizeCompany('Acme Trust'));
});

test('trailing punctuation after NA does not block the fold', () => {
  assert.equal(normalizeCompany('Acme Bank NA,'), normalizeCompany('Acme Bank NA'));
  assert.equal(normalizeCompany('Acme Bank, N.A.,'), normalizeCompany('Acme Bank'));
});

test('a dotted N.A. folds only after a bank-style name, like the undotted form', () => {
  assert.equal(normalizeCompany('Groupe N.A.'), normalizeCompany('Groupe NA'));
  assert.notEqual(normalizeCompany('Groupe N.A.'), normalizeCompany('Groupe'));
});

test('an invite company with a trailing parenthetical still folds N.A.', () => {
  assert.equal(normalizeCompanyName('Acme Bank, N.A. (US)'), normalizeCompanyName('Acme Bank, N.A.'));
  assert.equal(normalizeCompanyName('Acme Bank NA (US)'), normalizeCompanyName('Acme Bank'));
  assert.notEqual(normalizeCompanyName('Groupe NA (US)'), normalizeCompanyName('Groupe'));
});

test('a legal form after N.A. does not hide the association suffix', () => {
  assert.equal(normalizeCompanyName('Acme Bank, N.A. Inc.'), normalizeCompanyName('Acme Bank, N.A.'));
  assert.equal(normalizeCompanyName('Acme Bank NA Inc'), normalizeCompanyName('Acme Bank'));
  assert.notEqual(normalizeCompanyName('Groupe NA Inc'), normalizeCompanyName('Groupe'));
});

test('a CJK legal form does not hide a leading The', () => {
  assert.equal(normalizeCompanyName('株式会社 The Acme'), normalizeCompanyName('The Acme'));
});

test('a generic descriptor after N.A. does not hide the association suffix', () => {
  assert.equal(normalizeCompanyName('Acme Bank, N.A. Holdings'), normalizeCompanyName('Acme Bank, N.A.'));
  assert.notEqual(normalizeCompanyName('Groupe NA Holdings'), normalizeCompanyName('Groupe'));
});

test('a parenthetical before The still folds the article', () => {
  assert.equal(normalizeCompanyName('(US) The Acme'), 'acme');
});

test('a bare The with a parenthetical keeps a non-empty key', () => {
  assert.equal(normalizeCompanyName('The (US)'), 'the');
  assert.equal(normalizeCompanyName('The'), 'the');
});

test('The followed by a parenthetical keeps the parenthesis for the strip', () => {
  assert.equal(normalizeCompanyName('The(US) Acme'), 'acme');
  assert.equal(normalizeCompanyName('The Acme'), 'acme');
});

test('a doubled leading The is not collapsed without a CJK form', () => {
  assert.notEqual(normalizeCompanyName('The The Acme'), normalizeCompanyName('The Acme'));
});

test('The plus only a CJK legal form keeps the bare The key', () => {
  assert.equal(normalizeCompanyName('The 株式会社'), 'the');
});

test('The plus only a Latin legal form keeps the bare The key', () => {
  assert.equal(normalizeCompanyName('The Inc.'), 'the');
  assert.equal(normalizeCompanyName('The Co'), 'the');
  assert.equal(normalizeCompanyName('The Acme Inc.'), 'acme');
});

test('an accented article folds like a plain one before the bare-The fallback', () => {
  assert.equal(normalizeCompanyName('Thé Inc.'), normalizeCompanyName('The Inc.'));
  assert.equal(normalizeCompanyName('Thé Inc.'), 'the');
});
