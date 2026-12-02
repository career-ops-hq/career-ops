// tests/jd-skill-gap-pt-headers.test.mjs — Portuguese (pt-PT / pt-BR)
// requirement, nice-to-have and closing headings must be recognized.
//
// Before this, only "Requisitos" (shared with Spanish) opened a block. A
// Portuguese posting headed "Perfil", "O que procuramos" or "Competências"
// gave "JD skills found: 0" and LOW CONFIDENCE (no-requirements-section), and
// with no closer a "Benefícios" or "Regalias" block stayed open and its perks
// were scored as required skills. modes/pt/ makes Portuguese a supported
// market, as modes/es/ did for the Spanish headings (#5664).
import { test } from 'node:test';
import assert from 'node:assert';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { extractJdSkills, extractJdSkillsByClass } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);

const BULLETS = '\n- Excel\n- Revit\n- Tekla\n';
const EXPECTED = ['Excel', 'Revit', 'Tekla'];

for (const heading of [
  'Perfil', 'PERFIL', 'Perfil:', '## Perfil', '**Perfil:**', 'O perfil', 'O perfil que procuramos:',
  'Perfil pretendido', 'Perfil procurado', 'Perfil do candidato', 'O teu perfil', 'O seu perfil',
  'O que procuramos', 'Quem procuramos', 'Procuramos', 'O que esperamos',
  'Competências', 'Competencias técnicas', 'Conhecimentos', 'Conhecimentos técnicos',
  'Habilitações', 'Habilitacoes literárias',
]) {
  test(`Portuguese heading "${heading}" opens a requirements block`, () => {
    const scan = extractJdSkillsByClass(`${heading}${BULLETS}`);
    assert.deepStrictEqual(scan.required, EXPECTED);
    assert.deepStrictEqual(scan.preferred, []);
  });
}

for (const heading of [
  'Valorizamos', 'Valorizamos:', 'Valoriza-se', 'Valorizado', 'Será valorizado',
  'Diferenciais', 'Mais-valias', 'Fatores de preferência', 'Factores de preferência',
]) {
  test(`Portuguese nice-to-have heading "${heading}" opens a preferred block`, () => {
    const scan = extractJdSkillsByClass(`${heading}${BULLETS}`);
    assert.deepStrictEqual(scan.required, []);
    assert.deepStrictEqual(scan.preferred, EXPECTED);
  });
}

// A skill after the closer must stay out: if the closer did not match, Tekla
// would leak into the requirements block.
for (const closer of [
  'Benefícios', 'Beneficios', 'Regalias', 'O que oferecemos', 'Oferecemos', 'O que temos para ti?',
  'O que temos para você', 'Condições',
  'Remuneração', 'Funções', 'Funcoes', 'Tarefas', 'Principais responsabilidades',
  'As tuas funções', 'O que vais fazer', 'O desafio', 'Sobre nós', 'Quem somos',
  'Sobre a empresa', 'Sobre a função', 'Como candidatar', 'Candidatura',
  'Processo de recrutamento', 'Processo de seleção', 'Igualdade de oportunidades',
]) {
  test(`a Portuguese closing heading (${closer}) ends the requirements block`, () => {
    assert.deepStrictEqual(extractJdSkills(`Requisitos\n- Excel\n${closer}\n- Tekla\n`), ['Excel']);
  });
}

// The bare words also start ordinary sentences; those must not open a block.
for (const prose of [
  'Perfil dinâmico e proativo, com gosto por desafios.',
  'Procuramos alguém apaixonado por dados.',
  'O perfil da equipa é muito diverso.',
]) {
  test(`the sentence "${prose}" does not open a block`, () => {
    assert.deepStrictEqual(extractJdSkills(`${prose}${BULLETS}`), []);
  });
}

test('"Valorizamos" opening a sentence does not turn the block into nice-to-haves', () => {
  const scan = extractJdSkillsByClass('Requisitos\n- Excel\nValorizamos a diversidade e a inclusão.\n- Revit\n');
  assert.deepStrictEqual(scan.required, ['Excel', 'Revit']);
  assert.deepStrictEqual(scan.preferred, []);
});

test('the Spanish headings that share words with Portuguese still work', () => {
  assert.deepStrictEqual(extractJdSkills(`Perfil del cargo${BULLETS}`), EXPECTED);
  assert.deepStrictEqual(extractJdSkills(`Requisitos\n- Excel\nBeneficios\n- Tekla\n`), ['Excel']);
});
