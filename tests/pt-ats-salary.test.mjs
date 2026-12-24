import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL('../modes/pt/' + file, import.meta.url), 'utf8');
const policy = read('_shared.md').split('### Pretensão salarial em formulário numérico')[1]?.split('\n### ')[0] ?? '';
const evaluation = read('oferta.md').split('## Bloco D —')[1].split('\n## ')[0];
const apply = read('aplicar.md');
const salaryFields = apply.split('**Campos específicos do mercado brasileiro')[1].split('**Formato de output:**')[0];

test('a JD-only evaluation can prepare a personal anchor while pay stays unknown', () => {
  assert.match(evaluation, /antes de ver o formulário/);
  assert.match(evaluation, /Pretensão salarial em formulário numérico/);
  assert.match(evaluation, /advertised_comp.{0,8}null/);
  assert.match(evaluation, /neutra na pontuação/);
  assert.match(evaluation, /continue a avaliação/);
});

test('selection uses the candidate’s own policy for employer, level, contract and commuting costs', () => {
  assert.match(policy, /preferências explícitas/);
  assert.match(policy, /P0–P25.*P50.*P75–P100/);
  assert.match(policy, /título genérico.*Pleno/);
  assert.match(policy, /CLT.*hipótese.*PJ/);
  assert.match(policy, /deslocamento.*antes de aceitar/);
  assert.match(policy, /faltar.*escolha/);
});

test('numeric and free-text forms use different answers and respect draft-only mode', () => {
  assert.match(salaryFields, /texto livre/);
  assert.match(salaryFields, /campo numérico.*único valor/);
  assert.match(salaryFields, /confirmar.*antes de preencher/);
  assert.match(salaryFields, /Draft without saving.*vaga visível/);
});

test('the submitted salary belongs with the confirmed answers for the matching posting', () => {
  const submitted = apply.split('Se o candidato confirmar que enviou a candidatura:')[1];
  assert.match(submitted, /Application Answers.*pretensão efetivamente enviada.*submitted/);
  assert.doesNotMatch(salaryFields, /registre o valor como .stated/i);
});
