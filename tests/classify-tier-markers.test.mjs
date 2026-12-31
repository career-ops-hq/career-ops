import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

const cases = [
  // A programme director runs the apprenticeship programme; they are not an apprentice.
  ['Apprenticeship Programme Director', 'senior'],
  ['Apprenticeship Program Director', 'senior'],
  ['Apprentice Programme Lead', 'senior'],
  ['Apprenticeship Programme Manager', 'intern'],
  ['Software Apprentice', 'intern'],
  // "Jr" is the abbreviation of Junior, like "Sr" of Senior.
  ['Jr. Developer', 'entry'],
  ['Jr Data Analyst', 'entry'],
  ['Software Developer (Jr.)', 'entry'],
  // British and Australian postings write "Snr" and "Jnr". Unread, they fell
  // to the 'mid' default, so skip_tiers: [mid] dropped them.
  ['Snr Data Engineer', 'senior'],
  ['Snr. Software Engineer', 'senior'],
  ['Jnr Data Engineer', 'entry'],
  ['Jnr. Developer', 'entry'],
  // A leading Snr or Jnr is the role's level, ahead of a later marker.
  ['Snr Intern Coordinator', 'senior'],
  ['Jnr Staff Accountant', 'entry'],
  // The guards read them as they read "Sr" and "Jr".
  ['Jnr, Associate Dean of Students', 'entry'],
  ['Intern Program Snr Manager', 'senior'],
  ['Jnr, Office of the Intern Program Director', 'entry'],
  // Accented and translated level words.
  ['Desenvolvedor Sênior', 'senior'],
  ['Desarrollador Sénior', 'senior'],
  ['Desenvolvedor Júnior', 'entry'],
  ['Analista Júnior', 'entry'],
  ['Fresher - Java Developer', 'entry'],
  // Explicit early-career phrases.
  ['New Grad SWE', 'entry'],
  ['New Graduate Software Engineer', 'entry'],
  ['Software Engineer, Early Career', 'entry'],
  ['Software Engineer - Early-Career', 'entry'],
  // Internship words from other languages, and apprenticeships.
  ['Werkstudent Softwareentwicklung', 'intern'],
  ['Praktikum Softwareentwicklung', 'intern'],
  ['Azubi Fachinformatiker', 'intern'],
  ['Stagiaire développeur', 'intern'],
  ['Becario de Desarrollo', 'intern'],
  ['Estagiário de TI', 'intern'],
  ['Working Student, Backend', 'intern'],
  ['Software Engineer Apprentice', 'intern'],
  // Senior words that were missing.
  ['SVP, Engineering', 'senior'],
  ['EVP Sales', 'senior'],
  ['Vice-President, Product', 'senior'],
  ['Associate Vice-President, Product', 'senior'],
  ['Distinguished Engineer', 'senior'],
  // Guards that must hold.
  ['Graduate Software Engineer', 'mid'],
  ['Senior Living Sales Counselor', 'mid'],
  ['Sénior Living Sales Counselor', 'mid'],
  ['Intern - Office of the Vice-President', 'intern'],
  ['Senior Intern Coordinator', 'senior'],
  ['Junior Staff Accountant', 'entry'],
  ['Associate Professor of Physics', 'senior'],
  // Review follow-ups: the marker clause may carry office text before the
  // bridge, and every new level marker counts in the guards.
  ['Intern, Office of the Apprenticeship Programme Director', 'intern'],
  ['Stagiaire, Apprenticeship Programme Director', 'intern'],
  ['Apprentice, Office of the Associate Dean', 'intern'],
  ['New Grad Associate Director', 'entry'],
];

for (const [title, tier] of cases) {
  test(`${JSON.stringify(title)} is ${tier}`, () => {
    assert.equal(classifyTier(title), tier);
  });
}

test('review follow-ups: separator for own-clause markers, fresher and praktikum lead', () => {
  assert.equal(classifyTier('Intern and Graduate Program Director'), 'senior');
  assert.equal(classifyTier('Graduate Program Director'), 'senior');
  assert.equal(classifyTier('Intern, Office of the Apprenticeship Programme Director'), 'intern');
  assert.equal(classifyTier('Fresher Associate Director'), 'entry');
  assert.equal(classifyTier('Praktikum, Office of the Associate Dean'), 'intern');
  assert.equal(classifyTier('Associate Director'), 'senior');
});

test('accented and long-form junior markers suppress the associate guard', () => {
  assert.equal(classifyTier('Júnior Associate Director'), 'entry');
  assert.equal(classifyTier('Auszubildende, Office of the Associate Dean'), 'intern');
});

test('accented junior in a programme bridge matches the ASCII reading', () => {
  assert.equal(classifyTier('Júnior Program Director'), 'senior');
  assert.equal(classifyTier('Junior Program Director'), 'senior');
});
