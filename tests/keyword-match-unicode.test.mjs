import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeCoverage } from '../keyword-match.mjs';

test('coverage matches canonically equivalent accents in either input', () => {
  const composed = 'analyse de données';
  const decomposed = composed.normalize('NFD');

  for (const [keyword, cvTerm] of [[composed, decomposed], [decomposed, composed]]) {
    assert.deepEqual(analyzeCoverage([keyword], `Expérience en ${cvTerm}.`).present, [keyword]);
  }
});

test('coverage keeps accents significant', () => {
  assert.deepEqual(analyzeCoverage(['analyse de données'], 'Analyse de donnees.').present, []);
});
