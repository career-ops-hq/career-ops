// "C", "C++" and "C#" are three languages, and the R in "R&D" is none. Counting
// one as another told a candidate that a missing skill was already in the CV.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCoverage, cvTermsNotInJd } from '../keyword-match.mjs';

test('a one-letter language is not found inside another name', () => {
  for (const [keyword, cv] of [
    ['C', 'Ten years of C++ and C#.'],
    ['F', 'Wrote the pricing engine in F#.'],
    ['R', 'Led the R&D team.'],
    ['D', 'Led the R&D team.'],
    ['R', 'Led R&D+ teams.'],
    ['R', '#R&D#Python'],
  ]) assert.deepEqual(analyzeCoverage([keyword], cv).missing, [keyword], cv);
});

test('the language itself is still found next to them', () => {
  for (const [keyword, cv] of [
    ['C', 'Firmware in C/C++.'],
    ['C', 'Languages: C++, C, Rust'],
    ['C++', 'Languages: C, C++'],
    ['C#', 'C#/.NET services'],
    ['R', 'Models in R & Python for the R&D team.'],
    ['C', 'C++&C'],
    ['C', 'C&C++'],
    ['R', 'R&Python'],
    ['R', 'Python&R'],
    ['R', 'R&Développement'],
    ['R', 'Idée&R'],
    ['Python', '#Python#Java'],
    ['C++', '#C++#Python'],
    ['Java', 'Java 17+, Spring'],
    ['Research', 'Research&Development'],
  ]) assert.deepEqual(analyzeCoverage([keyword], cv).present, [keyword], cv);
});

test('a CV skill the posting names only as part of another one is listed', () => {
  assert.deepEqual(cvTermsNotInJd(['C++', 'R&D'], '## Skills\nC, R, C++'), ['C', 'R']);
  assert.deepEqual(cvTermsNotInJd(['R&Python'], '## Skills\nR'), []);
});
