// kebab() names the standard output files. Letters that NFKD leaves whole
// (ø, ß, ł, đ, æ, œ) used to be deleted: "Ørsted" became "rsted".
import test from 'node:test';
import assert from 'node:assert/strict';
import { kebab, buildOutputName, parseOutputName } from '../lib/output-names.mjs';

const cases = [
  ['Ørsted', 'orsted'], ['Straße GmbH', 'strasse-gmbh'], ['Łódź Tech', 'lodz-tech'],
  ['Æon Labs', 'aeon-labs'], ['Đà Nẵng Labs', 'da-nang-labs'], ['Œuvre', 'oeuvre'],
  ['Søren Ørsted', 'soren-orsted'], ['Müller & Söhne', 'muller-sohne'], ['Zoë Café', 'zoe-cafe'],
];
test('kebab folds letters that do not decompose', () => {
  for (const [input, want] of cases) assert.equal(kebab(input), want, input);
});
test('compatibility-form uppercase lowercases after NFKD', () => {
  // Mathematical bold letters have no case mapping; NFKD turns them into
  // ASCII uppercase, which a lowercase-then-normalize order would delete.
  assert.equal(kebab('\u{1D400}\u{1D402}\u{1D40C}\u{1D404} Corp'), 'acme-corp');
});
test('kebab still yields an empty slug for a name with no Latin letters', () => {
  assert.equal(kebab('日本電産'), '');
  assert.equal(kebab('Яндекс'), '');
});
test('a folded name round-trips through buildOutputName and parseOutputName', () => {
  const name = buildOutputName({ report: 7, company: 'Ørsted', kind: 'cv', candidate: 'Søren Łukasz', date: '2026-03-04' });
  assert.equal(name, '007-orsted-cv-soren-lukasz-2026-03-04.pdf');
  const parsed = parseOutputName(name);
  assert.equal(parsed.company, 'orsted');
  assert.equal(parsed.candidate, 'soren-lukasz');
});
