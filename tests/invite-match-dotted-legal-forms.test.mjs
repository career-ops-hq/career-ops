// tests/invite-match-dotted-legal-forms.test.mjs: a legal form spelled with
// dots ("S.A.", "N.V.", "L.L.C.") strips from the invite-match company key the
// way its undotted spelling does.
//
// normalizeCompanyName() turns every dot into a space before it strips the
// trailing legal forms, so "Acme S.A." became "acme s a" and the "sa" in
// LEGAL_SUFFIXES never matched. An invite or rejection signed "Acme S.A."
// scored 0.5 against the tracker's "Acme", and matchInvite(), which updates a
// row on its own only on an exact company match, left it for the candidate.
// companiesMatchIgnoringCorporateForm() in tracker-utils.mjs already joins a
// trailing run of single letters back into one word (collapseInitialisms);
// this is the same rule on the invite-match side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCompanyName, matchInvite } from '../invite-match.mjs';
import { companiesMatchIgnoringCorporateForm } from '../tracker-utils.mjs';

const DOTTED = ['Acme S.A.', 'Acme S.A.S.', 'Acme S.A.R.L.', 'Acme N.V.', 'Acme B.V.', 'Acme S.p.A.', 'Acme S.r.l.', 'Acme L.L.C.', 'Acme S.L.', 'Acme A.G.', 'Acme G.m.b.H.'];

test('a dotted legal form strips like its undotted spelling', () => {
  for (const name of DOTTED) assert.equal(normalizeCompanyName(name), 'acme', name);
  assert.equal(normalizeCompanyName('Globex Holdings S.A.'), normalizeCompanyName('Globex Holdings SA'));
  assert.equal(normalizeCompanyName('Acme S.A., Inc.'), 'acme');
  // A single-letter word before the form stays in the stem: the longest run
  // that spells a form is tried first, then shorter ones.
  assert.equal(normalizeCompanyName('Plan B S.A.'), 'plan b');
  assert.equal(normalizeCompanyName('Plan B S.A.S.'), 'plan b');
  assert.equal(normalizeCompanyName('Acme S.A.S.'), 'acme');
});

test('an invite signed with a dotted form is an exact match for the tracker row', () => {
  const rows = [{ num: 1, company: 'Acme', role: 'Backend Engineer', status: 'Applied', notes: '' }];
  for (const company of DOTTED) {
    assert.equal(matchInvite({ company }, rows)[0]?.nameScore, 1, company);
    assert.ok(companiesMatchIgnoringCorporateForm('Acme', company), company);
  }
});

test('initials that are not a legal form, or that are the whole name, stay', () => {
  assert.equal(normalizeCompanyName('Acme X.Y.'), 'acme x y');
  assert.equal(normalizeCompanyName('J.P. Morgan'), 'j p morgan');
  assert.equal(normalizeCompanyName('S.A.'), 's a');
  assert.equal(normalizeCompanyName('S.A.S.'), 's a s');
  assert.equal(normalizeCompanyName('G.m.b.H.'), 'g m b h');
  assert.equal(normalizeCompanyName('A.B.C.D.'), 'a b c d');
  assert.equal(normalizeCompanyName('A.B.C. Studios'), 'a b c studios');
  assert.notEqual(normalizeCompanyName('Acme S.A.'), normalizeCompanyName('Globex S.A.'));
});

test('a dotted group is read whole: one that spells no form keeps all its letters', () => {
  // "N.A.S.A." is one group. Its tail "S.A." is a form, but only whole groups
  // count, so the key does not collapse onto "Acme N.A.".
  assert.equal(normalizeCompanyName('Acme N.A.S.A.'), 'acme n a s a');
  const rows = [{ num: 1, company: 'Acme N.A.', role: 'Backend Engineer', status: 'Applied', notes: '' }];
  assert.ok(matchInvite({ company: 'Acme N.A.S.A.' }, rows)[0]?.nameScore < 1);
});

test('the invite key and companiesMatchIgnoringCorporateForm() agree on repeated and mixed forms', () => {
  // One dotted form is stripped, as companiesMatchIgnoringCorporateForm() joins
  // the whole dotted tail into one word: "S.A. S.A." is "sasa", no form.
  for (const name of ['Acme S.A. S.A.', 'Acme S.A., Inc.', 'Acme SA SA', 'Acme S.A.', 'Acme N.A.S.A.']) {
    assert.equal(normalizeCompanyName(name) === 'acme', companiesMatchIgnoringCorporateForm('Acme', name), name);
  }
});
