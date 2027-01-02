import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTitle } from '../prescore.mjs';

const score = (title, primary) => scoreTitle(title, { primary, archetypes: [] }).score;

for (const [posting, target] of [
  ['Fullstack Developer', 'Fullstack Engineer'],
  ['Full Stack Developer', 'Full Stack Engineer'],
  ['Full Stack Software Engineer', 'Fullstack Engineer'],
]) {
  test('a shared full-stack token is title overlap: ' + posting, () => {
    assert.equal(score(posting, [target]), 3);
  });
}

test('an unrelated title still scores 1 against a full-stack target', () => {
  assert.equal(score('Sales Developer', ['Fullstack Engineer']), 1);
});

for (const [posting, target] of [
  ['Director of SRE', 'Director of Site Reliability Engineering'],
  ['Platform SRE', 'Site Reliability Engineer'],
]) {
  test('a bare SRE keeps its own role words: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

test('an unrelated title still scores 1 against SRE', () => {
  assert.equal(score('Head of Sales', ['Site Reliability Engineer']), 1);
});

for (const [posting, target] of [
  ['SRE Manager', 'Site Reliability Manager'],
  ['Site Reliability Manager', 'SRE Manager'],
]) {
  test('SRE management titles stay one title: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

for (const [posting, target] of [
  ['SRE', 'Site Reliability Engineer'],
  ['Site Reliability Engineer', 'SRE'],
  ['Site-Reliability Engineer', 'Site Reliability Engineer'],
]) {
  test('SRE and Site Reliability Engineer are one title: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

for (const [posting, target] of [
  ['SRE Manager', 'Site Reliability Engineer'],
  ['Site Reliability Engineer', 'SRE Manager'],
  ['SRE Manager', 'SRE'],
]) {
  test('an SRE management title is not the engineer role: ' + posting, () => {
    assert.equal(score(posting, [target]), 3);
  });
}

test('a bare SRE still matches as a title ending: Senior SRE', () => {
  assert.equal(score('Senior SRE', ['Site Reliability Engineer']), 5);
});

for (const [posting, target] of [
  ['Site Reliability Engineer II', 'Site Reliability Engineer'],
  ['Site Reliability Engineer', 'Site Reliability Engineer III'],
  ['Senior SRE II', 'Site Reliability Engineer'],
  ['Site Reliability Engineer IV', 'Site Reliability Engineer'],
  ['SRE', 'Site Reliability Engineer IV'],
]) {
  test('a level numeral does not change the SRE title: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

test('an SRE management title with a level numeral is still not the engineer role', () => {
  assert.equal(score('SRE Manager II', ['Site Reliability Engineer']), 3);
});
