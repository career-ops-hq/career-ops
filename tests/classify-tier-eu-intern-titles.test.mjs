// tests/classify-tier-eu-intern-titles.test.mjs — Dutch "stagiair" /
// "stagiair(e)", French "stage" / "alternance", and German "Ausbildung" mark
// internships or apprenticeships (#10484), without misclassifying English
// "stage" roles or German training leads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

test('all nine #10484 titles classify as intern', () => {
  for (const title of [
    'Stagiair Marketing & Communicatie',
    'Stagiair(e) Finance',
    'Assistant Directeur Artistique (H/F/X) - Stage',
    'Offre de stage de recherche Master 2',
    'Alternance - Commercial sédentaire (H/F)',
    'Ausbildung Friseur:in',
    'Stagiaire Marketing',
    'Praktikant Marketing',
    'Auszubildender Friseur',
  ]) {
    assert.equal(classifyTier(title), 'intern', title);
  }
});

test('stage false-positive guards stay mid', () => {
  for (const title of [
    'Stage Manager',
    'Early Stage Startup',
    'On-Stage Technician',
    'Events - Stage Manager',
  ]) {
    assert.equal(classifyTier(title), 'mid', title);
  }
});

test('German Leiter Ausbildung guards stay mid (not intern)', () => {
  for (const title of [
    'Leiter Ausbildung',
    'Leiter der Ausbildung',
    'Leiter für Ausbildung',
    'Leiterin der Ausbildung',
    'Leiter(in) Ausbildung',
    'Leiter(in) der Ausbildung',
    'Leiter(in) für Ausbildung',
  ]) {
    assert.equal(classifyTier(title), 'mid', title);
  }
});

test('new intern markers integrate with Guard (a) and Guard (b)', () => {
  assert.equal(classifyTier('Stagiair(e), Office of the Associate Dean'), 'intern');
  assert.equal(classifyTier('Stagiair(e), Office of the Intern Program Director'), 'intern');
  assert.equal(classifyTier('Offre de stage, Associate Director'), 'intern');
  assert.equal(classifyTier('Assistant (H/F/X) - Stage, Intern Program Director'), 'intern');
  assert.equal(classifyTier('Ausbildung, Office of the Associate Dean'), 'intern');
  assert.equal(classifyTier('Alternance, Office of the Associate Dean'), 'intern');
  assert.equal(classifyTier('Leiter Ausbildung, Associate Director'), 'senior');
  assert.equal(classifyTier('Leiter(in) Ausbildung, Associate Director'), 'senior');
  assert.equal(classifyTier('Stagiair(e) Program Director'), 'senior');
  assert.equal(classifyTier('Stagiair Program Director'), 'senior');
  assert.equal(classifyTier('Alternance Program Director'), 'senior');
  assert.equal(classifyTier('Développeur - Stage (H/F)'), 'intern');
});
