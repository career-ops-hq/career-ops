import test from 'node:test';
import assert from 'node:assert/strict';
import { matchTitle } from '../first-glance.mjs';
import { scoreTitle } from '../prescore.mjs';

const glance = (posting, target) => matchTitle(posting, [{ title: target, fit: 'primary' }]).level;
const score = (posting, target) => scoreTitle(posting, { primary: [target], archetypes: [] }).score;

for (const [a, b] of [
  ['Golang Developer', 'Go Developer'],
  ['NodeJS Developer', 'Node.js Developer'],
  ['VueJS Developer', 'Vue.js Developer'],
  ['ReactJS Developer', 'React Developer'],
  ['ReactJS Developer', 'React.js Developer'],
  ['React.js Developer', 'React Developer'],
  ['Go-to-Market Engineer', 'GTM Engineer'],
]) {
  for (const [posting, target] of [[a, b], [b, a]]) {
    test(`two spellings of one title match: "${posting}" for a "${target}" target`, () => {
      assert.equal(glance(posting, target), 'strong');
      assert.equal(score(posting, target), 5);
    });
  }
}

test('a "JS Developer" target keeps its Node.js and React.js postings and gains the NodeJS and ReactJS ones', () => {
  for (const posting of ['Node.js Developer', 'React.js Developer', 'NodeJS Developer', 'ReactJS Developer']) {
    assert.equal(glance(posting, 'JS Developer'), 'strong');
    assert.equal(score(posting, 'JS Developer'), 5);
  }
});

test('a "Market Manager" target keeps its Go-to-Market postings', () => {
  assert.equal(glance('Go-to-Market Manager', 'Market Manager'), 'strong');
  assert.equal(score('Go-to-Market Manager', 'Market Manager'), 5);
});

for (const [posting, target] of [
  ['Java Developer', 'Go Developer'],
  ['Go-to-Market Manager', 'Golang Developer'],
  ['Go-to-Market Manager', 'Go Developer'],
]) {
  test(`different roles stay unmatched: "${posting}" for a "${target}" target`, () => {
    assert.equal(glance(posting, target), 'none');
    assert.equal(score(posting, target), 1);
  });
}
