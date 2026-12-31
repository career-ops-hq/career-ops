// tests/legal-suffixes-kg-lda-sro.test.mjs: the KG and OHG partnerships, the
// Portuguese Lda, the Czech and Slovak s.r.o., the Norwegian ASA and the
// Japanese K.K. and G.K. are corporate forms, like GmbH, Ltda, AS and AB.
//
// LEGAL_SUFFIXES (tracker-utils.mjs) had none of them, although career-ops ships
// German, Portuguese, Polish, Norwegian and Japanese market modes. A German
// employer is very often a "GmbH & Co. KG", and companiesMatchIgnoringCorporateForm()
// accepts a longer name only when every extra token is a form, so "Acme GmbH &
// Co. KG" never matched the tracker's "Acme": dedup, merge and the invite and
// reply matchers each read two employers. invite-match.mjs updates a row on its
// own only on an exact company match, so an invite signed "Acme KG" was left
// for the candidate to file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCompanyName, matchInvite } from '../invite-match.mjs';
import { companiesMatchIgnoringCorporateForm, LEGAL_SUFFIXES } from '../tracker-utils.mjs';

const FORMS = ['kg', 'ohg', 'lda', 'sro', 'asa', 'kk', 'gk'];

test('each form is a legal suffix', () => {
  for (const form of FORMS) assert.ok(LEGAL_SUFFIXES.includes(form), form);
});

test('a name with one of these forms matches the bare name', () => {
  for (const name of [
    'Acme KG', 'Acme GmbH & Co. KG', 'Acme OHG', 'Acme Lda', 'Acme, Lda.',
    'Acme s.r.o.', 'Acme ASA', 'Acme K.K.', 'Acme G.K.',
  ]) {
    assert.ok(companiesMatchIgnoringCorporateForm('Acme', name), name);
  }
});

test('the undotted forms leave the company key', () => {
  for (const name of ['Acme KG', 'Acme OHG', 'Acme Lda', 'Acme SRO', 'Acme ASA', 'Acme KK', 'Acme GK']) {
    assert.equal(normalizeCompanyName(name), 'acme', name);
  }
  assert.equal(normalizeCompanyName('Robert Bosch KG'), 'robert bosch');
});

test('an invite signed with one of these forms is an exact match for the tracker row', () => {
  const rows = [{ num: 1, company: 'Acme', role: 'Backend Engineer', status: 'Applied', notes: '' }];
  for (const company of ['Acme KG', 'Acme Lda', 'Acme ASA', 'Acme KK']) {
    const [best] = matchInvite({ company }, rows);
    assert.equal(best?.nameScore, 1, company);
  }
});

test('a form never stands for a substantive word', () => {
  // The prefix rule still needs the shorter name to lead the longer one.
  assert.equal(companiesMatchIgnoringCorporateForm('Acme', 'Acme Robotics KG'), false);
  assert.equal(companiesMatchIgnoringCorporateForm('Acme Robotics KG', 'Acme Software KG'), false);
});
