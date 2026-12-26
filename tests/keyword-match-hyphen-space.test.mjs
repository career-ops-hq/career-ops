// tests/keyword-match-hyphen-space.test.mjs: a keyword written with a space
// also matches its hyphenated spelling in the CV.
//
// Matching searched the keyword exactly as written, so the JD keyword "full
// stack" came back missing against a CV titled "Full-Stack Developer", and the
// coverage report told the candidate to add a keyword the CV already carries.
// The rule runs one way only: a spaced spelling in the CV can be ordinary prose
// ("fine tuning the funnel" is not the skill "Fine-tuning"), so a hyphenated
// keyword still needs its hyphen. The guards below keep the rest as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCoverage, countOccurrences } from '../keyword-match.mjs';

const found = (keyword, cv) => analyzeCoverage([keyword], cv).present.includes(keyword);

test('a space in the keyword matches a hyphen in the CV', () => {
  for (const [keyword, cv] of [
    ['full stack', 'Développeur Full-Stack TypeScript / React / Node'],
    ['Full Stack Developer', 'Full-Stack Developer since 2024.'],
    ['end to end', 'Wrote end-to-end tests with Playwright.'],
    ['front end', 'Front-end work in React.'],
    ['state of the art', 'State-of-the-art retrieval.'],
  ]) assert.ok(found(keyword, cv), `${keyword} | ${cv}`);
  assert.equal(countOccurrences('full stack', 'full stack and full-stack'), 2);
});

test('a hyphen in the keyword does not match a space in the CV', () => {
  assert.equal(found('Fine-tuning', 'Improved conversion by fine tuning the funnel.'), false);
  assert.equal(found('end-to-end', 'Wrote end to end tests.'), false);
  assert.equal(found('Full-Stack', 'Full-Stack Developer'), true);
});

test('the separator rule adds no match a word boundary would refuse', () => {
  assert.equal(countOccurrences('full stack', 'fullstack developer'), 0);
  assert.equal(countOccurrences('full stack', 'full--stack'), 0);
  assert.equal(countOccurrences('end to end', 'end to endless'), 0);
  assert.equal(countOccurrences('react', 'react-native'), 1);
  assert.equal(countOccurrences('ci/cd', 'ci cd'), 0);
});

test('a single-word keyword is counted as before', () => {
  assert.equal(countOccurrences('java', 'javascript'), 0);
  assert.equal(countOccurrences('node.js', 'Node.js and node.js'), 2);
  assert.equal(countOccurrences('c++', 'C++ and c++.'), 2);
});
