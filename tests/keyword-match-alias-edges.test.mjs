import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCoverage, keywordCount, expandTerms } from '../keyword-match.mjs';

test('bare "programmatic" is not an equivalent of the Programmatic media aliases', () => {
  assert.equal(analyzeCoverage(['Programmatic Advertising'], 'Built programmatic access to the API.').coveragePct, 0);
  assert.ok(!expandTerms('Programmatic Advertising').includes('programmatic'));
  assert.ok(expandTerms('Programmatic Advertising').includes('programmatic display'));
});

test('"fine tuning" funnel prose does not count as the Fine-tuning skill', () => {
  assert.equal(analyzeCoverage(['Fine-tuning'], 'Improved conversion by fine tuning the funnel.').coveragePct, 0);
});

test('keywordCount counts each text span once across overlapping surface forms', () => {
  assert.equal(keywordCount('React.js', 'React.js'), 1);
  assert.equal(keywordCount('React.js', 'React.js and React.js'), 2);
});

test('canonical alias groups still bridge real spellings', () => {
  assert.equal(analyzeCoverage(['.NET'], 'Wrote dotnet services.').coveragePct, 100);
  assert.equal(analyzeCoverage(['scikit-learn'], 'used sklearn').coveragePct, 100);
});
