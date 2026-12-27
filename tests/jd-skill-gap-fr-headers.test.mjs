// tests/jd-skill-gap-fr-headers.test.mjs: French requirement, nice-to-have
// and closing headings must be recognized.
//
// No French heading opened a block: a posting headed "Profil recherché",
// "Compétences requises" or "Prérequis" gave "JD skills found: 0" and LOW
// CONFIDENCE (no-requirements-section), and with no closer an "Avantages" or
// "Rémunération" block stayed open and its perks were scored as required
// skills. modes/fr/ makes French a supported market, as modes/es/ and
// modes/pt/ did for the Spanish and Portuguese headings.
import { test } from 'node:test';
import assert from 'node:assert';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { extractJdSkills, extractJdSkillsByClass } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);

const BULLETS = '\n- Excel\n- Revit\n- Tekla\n';
const EXPECTED = ['Excel', 'Revit', 'Tekla'];

for (const heading of [
  'Profil recherché', 'PROFIL RECHERCHÉ', 'Profil recherché :', '## Profil recherché', '**Profil recherché**',
  'Le profil recherché', 'Profil recherche', 'Profil souhaité', 'Profil requis', 'Profil attendu',
  'Profil du candidat', 'Votre profil', 'Profil', 'Profil :', 'Le profil',
  'Ce que nous recherchons', 'Qui recherchons-nous ?', 'Nous recherchons :',
  'Compétences', 'Compétences requises', 'Compétences techniques', 'Competences techniques :',
  'Connaissances', 'Connaissances requises', 'Exigences', 'Exigences du poste',
  'Prérequis', 'Pré-requis', 'Prerequis', 'Vous avez :', 'Vous êtes',
]) {
  test(`French heading "${heading}" opens a requirements block`, () => {
    const scan = extractJdSkillsByClass(`${heading}${BULLETS}`);
    assert.deepStrictEqual(scan.required, EXPECTED);
    assert.deepStrictEqual(scan.preferred, []);
  });
}

for (const heading of [
  'Atouts', 'Atout :', 'Les plus', 'Un plus', 'Serait un plus', 'Compétences appréciées',
]) {
  test(`French nice-to-have heading "${heading}" opens a preferred block`, () => {
    const scan = extractJdSkillsByClass(`${heading}${BULLETS}`);
    assert.deepStrictEqual(scan.required, []);
    assert.deepStrictEqual(scan.preferred, EXPECTED);
  });
}

// A skill after the closer must stay out: if the closer did not match, Tekla
// would leak into the requirements block.
for (const closer of [
  'Avantages', 'Ce que nous offrons', 'Ce que nous proposons', 'Nous offrons', 'Nous proposons :',
  'Notre offre', 'Rémunération', 'Remuneration', 'Salaire', 'Missions', 'Vos missions', 'Missions principales',
  'Responsabilités', 'Vos responsabilités', 'À propos', 'À propos de nous', 'A propos de Concord',
  'Qui sommes-nous ?', 'Pourquoi nous rejoindre ?', 'Comment postuler', 'Pour postuler', 'Candidature',
  'Processus de recrutement', 'Description du poste', 'Descriptif du poste', 'Le poste',
]) {
  test(`a French closing heading (${closer}) ends the requirements block`, () => {
    assert.deepStrictEqual(extractJdSkills(`Profil recherché\n- Excel\n${closer}\n- Tekla\n`), ['Excel']);
  });
}

// The bare words also start ordinary sentences; those must not open a block.
for (const prose of [
  'Profil dynamique et autonome, avec le goût du défi.',
  'Compétences en gestion de projet bienvenues.',
  'Vous avez envie de nous rejoindre ?',
  'Atout majeur : la curiosité.',
  'Nous recherchons une personne passionnée par les données.',
]) {
  test(`the sentence "${prose}" does not open a block`, () => {
    assert.deepStrictEqual(extractJdSkills(`${prose}${BULLETS}`), []);
  });
}

// The same sentences inside a block must not close it either.
for (const prose of [
  'Missions de conseil appréciées.',
  'Candidature spontanée possible.',
  'Le poste demande de la rigueur.',
]) {
  test(`the sentence "${prose}" does not close a block`, () => {
    assert.deepStrictEqual(extractJdSkills(`Profil recherché\n- Excel\n${prose}\n- Tekla\n`), ['Excel', 'Tekla']);
  });
}

test('a French posting with missions, profile and nice-to-haves is read in full', () => {
  const jd = [
    'À propos de Concord',
    'Concord développe des outils local-first.',
    'Missions',
    '- Livrer de petites PR avec Jira',
    'Profil recherché',
    '- Bonnes bases JavaScript',
    '- React de préférence',
    'Atouts',
    '- Postgres',
    'Avantages',
    '- Mutuelle Alan',
  ].join('\n');
  const scan = extractJdSkillsByClass(jd);
  assert.deepStrictEqual(scan.required.includes('Jira'), false);
  assert.deepStrictEqual(scan.required.includes('JavaScript'), true);
  assert.deepStrictEqual(scan.required.includes('React'), true);
  assert.deepStrictEqual(scan.preferred, ['Postgres']);
  assert.deepStrictEqual(scan.required.includes('Alan'), false);
});

test('the Portuguese and Spanish headings that share words with French still work', () => {
  assert.deepStrictEqual(extractJdSkills(`Perfil${BULLETS}`), EXPECTED);
  assert.deepStrictEqual(extractJdSkills(`Perfil del cargo${BULLETS}`), EXPECTED);
  assert.deepStrictEqual(extractJdSkills(`Requisitos\n- Excel\nBeneficios\n- Tekla\n`), ['Excel']);
});
