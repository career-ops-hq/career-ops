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
