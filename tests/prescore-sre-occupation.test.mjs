import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTitle } from '../prescore.mjs';

const score = (title, primary) => scoreTitle(title, { primary, archetypes: [] }).score;

// The folded bare "sre" ending rule must not swallow the explicit occupation
// phrase: a trailing parenthetical does not turn the engineer title into a
// different role.
for (const [posting, target] of [
  ['Site Reliability Engineer (Remote)', 'Site Reliability Engineer'],
  ['Site Reliability Engineer', 'Site Reliability Engineer (Remote)'],
  ['Senior Site Reliability Engineer', 'Site Reliability Engineer'],
]) {
  test('an explicit SRE Engineer occupation still matches: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

for (const [posting, target] of [
  ['SRE Manager', 'Site Reliability Engineer'],
  ['SRE Manager (Remote)', 'Site Reliability Engineer'],
]) {
  test('an SRE management title is not the engineer role: ' + posting, () => {
    assert.equal(score(posting, [target]), 3);
  });
}

for (const posting of [
  'Manager, Site Reliability Engineer (Remote)',
  'Director, Site Reliability Engineer (Remote)',
  'Head of Site Reliability Engineer (Remote)',
]) {
  test('a leadership title around the explicit SRE Engineer phrase is not the engineer role: ' + posting, () => {
    assert.equal(score(posting, ['Site Reliability Engineer']), 3);
  });
}
