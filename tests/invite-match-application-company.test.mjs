// tests/invite-match-application-company.test.mjs — the company named after the
// usual application wording.
//
// "Thank you for applying to Acme" named no company, and "your interest in
// joining Acme" named "joining Acme", so a pasted rejection found no tracker row,
// or a row --apply refused as an uncertain match.
// Run: node --test tests/invite-match-application-company.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeInvite, extractCompany } from '../invite-match.mjs';

const NAMED = [
  ['Thank you for applying to Acme.', 'Acme'],
  ['Thanks for taking the time to apply to Acme!', 'Acme'],
  ['You recently applied to Acme, Inc.', 'Acme, Inc'],
  ['Thank you for applying to Bank of America. We will be in touch.', 'Bank of America'],
  ['Thank you for your interest in joining Acme. Unfortunately, the role was filled.', 'Acme'],
  ['Thank you for your interest in working at Acme.', 'Acme'],
  ['Thank you for your interest in a career at Acme.', 'Acme'],
  ['Thank you for your interest in the Data Engineer role at Acme.', 'Acme'],
  ['Thank you for your interest in Acme and the Data Engineer role.', 'Acme'],
  ["Thank you for your interest in Acme's Data Engineer role.", 'Acme'],
  ["Thank you for your interest in McDonald's.", "McDonald's"],
  ['Thank you for your interest in Procter and Gamble.', 'Procter and Gamble'],
  ['Thank you for your application for the Data Engineer role at Acme.', 'Acme'],
  ['Thank you for your application to the Data Engineer role at Acme.', 'Acme'],
  ['We reviewed your application for Data Engineer at Acme and will not be moving forward.', 'Acme'],
  ['We would like to invite you to an interview for the Data Engineer role at Acme on January 5, 2027.', 'Acme'],
  ['Thank you for applying to Nestlé.', 'Nestlé'],
];
for (const [text, company] of NAMED) {
  test(`company: ${text}`, () => assert.equal(extractCompany(text), company));
}

const UNNAMED = [
  'Thank you for applying to our role. We work at Stripe.',
  'We cannot offer you the role you applied for at this time.',
  'We are not moving forward with your application for the role at this stage.',
  'Thank you for applying to the position.',
  'Thank you for applying to Senior Data Engineer.',
];
for (const text of UNNAMED) {
  test(`no company: ${text}`, () => assert.equal(extractCompany(text), null));
}

test('the rejection matches its tracker row by the exact name', () => {
  const rows = [
    { num: 1, date: '2026-11-01', company: 'Acme', role: 'Data Engineer', status: 'Applied' },
    { num: 2, date: '2026-11-01', company: 'Globex', role: 'Data Engineer', status: 'Applied' },
  ];
  for (const opening of ['Thank you for applying to Acme.', 'Thank you for your interest in joining Acme.']) {
    const read = analyzeInvite(`${opening} Unfortunately, we will not be moving forward with your application.`, rows);
    assert.equal(read.classification, 'rejection');
    assert.deepEqual(read.candidates.map((candidate) => [candidate.company, candidate.nameScore]), [['Acme', 1]], opening);
  }
});

test('long hostile lines stay fast', () => {
  const started = performance.now();
  for (const unit of ['applying to ', 'interest in Acme ', 'application for a at ', 'applying to A', "interest in A's "]) extractCompany(unit.repeat(4000));
  assert.ok(performance.now() - started < 2000);
});

test('"for" inside a company name does not end it, "for" before the role does', () => {
  for (const [text, company] of [
    ['Thank you for your interest in Business for Social Responsibility.', 'Business for Social Responsibility'],
    ['Thank you for applying to Acme for the Data Engineer role.', 'Acme'],
    ['Thank you for applying to Acme for our Data Engineer opening.', 'Acme'],
    ['Thank you for applying to Acme for Data Engineer.', 'Acme'],
  ]) assert.equal(extractCompany(text), company, text);
});
