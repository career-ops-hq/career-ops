// tests/legal-suffixes-sasu-suarl.test.mjs: SASU and SUARL are corporate forms,
// like SAS and SARL.
//
// LEGAL_SUFFIXES (tracker-utils.mjs) carried the French SAS, SARL and EURL but
// not SASU, the single-shareholder SAS that many French employers are, nor
// SUARL, the single-member SARL of the OHADA law used across West and Central
// Africa (Senegal, Côte d'Ivoire, Cameroon...). normalizeCompanyName() kept the
// form in the key, so "Acme SASU" against the tracker's "Acme" scored 0.67
// instead of 1, and invite-match.mjs, which updates a row on its own only on an
// exact company match, left the invite or rejection for the candidate to file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCompanyName, matchInvite } from '../invite-match.mjs';
import { companiesMatchIgnoringCorporateForm, LEGAL_SUFFIXES } from '../tracker-utils.mjs';

test('SASU and SUARL are stripped like SAS and SARL', () => {
  for (const name of ['Acme SAS', 'Acme SASU', 'Acme SARL', 'Acme SUARL']) {
    assert.equal(normalizeCompanyName(name), 'acme', name);
  }
  assert.equal(normalizeCompanyName('Wave Mobile Money SUARL'), 'wave mobile money');
  assert.ok(LEGAL_SUFFIXES.includes('sasu') && LEGAL_SUFFIXES.includes('suarl'));
});

test('an invite signed with SASU or SUARL is an exact match for the tracker row', () => {
  const rows = [{ num: 1, company: 'Acme', role: 'Développeur Full-Stack', status: 'Applied', notes: '' }];
  for (const company of ['Acme SASU', 'Acme SUARL']) {
    const [best] = matchInvite({ company }, rows);
    assert.equal(best?.nameScore, 1, company);
  }
  assert.ok(companiesMatchIgnoringCorporateForm('Acme', 'Acme SASU'));
  assert.ok(companiesMatchIgnoringCorporateForm('Acme', 'Acme SUARL'));
});

test('the words are stripped only as a trailing form', () => {
  assert.equal(normalizeCompanyName('Sasu Studio'), 'sasu studio');
  assert.equal(normalizeCompanyName('Suarl Conseil'), 'suarl conseil');
  assert.equal(companiesMatchIgnoringCorporateForm('Acme', 'Globex SASU'), false);
});
