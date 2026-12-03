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
