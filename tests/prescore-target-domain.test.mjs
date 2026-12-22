import test from 'node:test';
import assert from 'node:assert/strict';
import { prescore, scoreDomain, UNKNOWN_SCORE } from '../prescore.mjs';

test('a configured non-software primary role proceeds without a domain penalty', () => {
  const score = (title) => prescore({
    jdText: `${title}\nAcme Corp\n\nRequirements:\n- Kubernetes\n- Terraform\n- Go\n- Rust\n- Python\n\nSalary: $88,000 - $95,000 per year`,
    cvText: 'Senior accountant. IFRS consolidation, SAP FI, audit for 6 years. Python.',
    profile: {
      pipeline: { prescore: { enabled: true } },
      compensation: { minimum: 100000, currency: 'USD' },
      target_roles: { primary: [title] },
    },
  });
  const accountant = score('Senior Accountant');
  const analyst = score('Senior Data Analyst');
  assert.equal(accountant.signals.title.score, 5);
  assert.equal(accountant.signals.domain.score, UNKNOWN_SCORE);
  assert.match(accountant.signals.domain.evidence, /accountant/);
  assert.equal(accountant.score, analyst.score);
  assert.equal(accountant.verdict, 'proceed');
  assert.equal(analyst.verdict, 'proceed');
  assert.notEqual(accountant.dominantNegative?.signal, 'domain');
});

test('domain matching distinguishes a leadership role from its non-leadership counterpart', () => {
  for (const [leader, other] of [
    ['Chief Nursing Officer', 'Nursing Officer'],
    ['Head Warehouse Associate', 'Warehouse Associate'],
  ]) {
    assert.equal(scoreDomain(leader, { primary: [other] }).score, 1);
    assert.equal(scoreDomain(other, { primary: [leader] }).score, 1);
    assert.equal(scoreDomain(leader, { primary: [leader] }).score, UNKNOWN_SCORE);
  }
});

test('the domain signal recognizes plural and hyphenated configured archetypes', () => {
  const result = prescore({
    title: 'Truck Driver',
    jdText: 'Truck Driver\nAcme Corp',
    cvText: 'Commercial truck driver.',
    profile: { target_roles: { archetypes: [{ name: 'Regional Truck-Drivers' }] } },
  });
  assert.equal(result.signals.domain.score, UNKNOWN_SCORE);
  assert.match(result.signals.domain.evidence, /truck driver/);
});

test('unrelated occupations still reduce the domain score', () => {
  assert.equal(scoreDomain('Cashier', { primary: ['Software Engineer', 'Senior Accountant'] }).score, 1);
});

test('a configured occupation still matches with an unrelated denylisted title modifier', () => {
  const result = scoreDomain('Accountant (Nursing)', { primary: ['Accountant'] });
  assert.equal(result.score, UNKNOWN_SCORE);
  assert.match(result.evidence, /Accountant/);
});

test('sharing a denylisted word does not exempt a different occupation', () => {
  const result = scoreDomain('Nurse Practitioner', { archetypes: ['Nurse Informatics Analyst'] });
  assert.equal(result.score, 1);
});

test('a plural occupation does not qualify for a distinct configured role', () => {
  const targets = { primary: ['Warehouse Associate Trainer'] };
  assert.equal(scoreDomain('Warehouse Associate', targets).score, 1);
  assert.equal(scoreDomain('Warehouse Associates', targets).score, 1);
  assert.equal(scoreDomain('Warehouse Associates', { primary: ['Warehouse Associate'] }).score, UNKNOWN_SCORE);
});

test('a configured occupation noun matches singular and plural posting titles', () => {
  for (const title of ['Truck Driver', 'Truck Drivers']) {
    for (const role of ['Driver', 'Drivers']) {
      assert.equal(scoreDomain(title, { primary: [role] }).score, UNKNOWN_SCORE, `${title} / ${role}`);
    }
  }
  assert.equal(scoreDomain('Truck Drivers', { primary: ['Delivery Drivers'] }).score, 1);
});

test('a configured occupation matches across a leading seniority qualifier', () => {
  for (const title of ['Nursing Associate', 'Nursing Associates']) {
    assert.equal(scoreDomain(title, { primary: ['Senior Nursing Associates'] }).score, UNKNOWN_SCORE);
    assert.equal(scoreDomain(title, { primary: ['Senior Nursing Associates Trainer'] }).score, 1);
  }
  assert.equal(scoreDomain('Cashiers', { primary: ['Senior Night Cashiers'] }).score, 1);
});
