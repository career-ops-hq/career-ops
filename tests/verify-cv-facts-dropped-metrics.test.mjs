// A one-bullet rewrite that leaves out a metric the bullet states gets a
// warning, not a refusal (#9917). The bullet is the one from the issue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { droppedMetricClaims } from '../verify-cv-facts.mjs';

const ORIGINAL = 'Reduced deployment time by 40% using Python scripts.';

test('a rewrite that removes a metric reports it', () => {
  assert.deepEqual(droppedMetricClaims('Reduced deployment time using Python scripts.', ORIGINAL), ['40%']);
  assert.deepEqual(droppedMetricClaims('Cut cost by 30% across 3 teams.', 'Cut cost by 30%, saving $1.2 million across 3 teams.'), ['$1.2m']);
});

test('a metric kept, or written another way, is not reported', () => {
  assert.deepEqual(droppedMetricClaims('Cut deployment time by 40% with Python.', ORIGINAL), []);
  assert.deepEqual(droppedMetricClaims('Reduced deployment time by 40 percent using Python scripts.', ORIGINAL), []);
  assert.deepEqual(droppedMetricClaims('Led a team of 5.', 'Led a team.'), []);
});

test('both ends of a range count, in either order', () => {
  assert.deepEqual(droppedMetricClaims('Managed 5 engineers.', 'Managed 3–5 engineers.'), ['3 engineers']);
  assert.deepEqual(droppedMetricClaims('Managed 3 to 5 engineers.', 'Managed 3–5 engineers.'), []);
  assert.deepEqual(droppedMetricClaims('Cut build time to 5 minutes from 10.', 'Cut build time from 10 to 5 minutes.'), []);
  assert.deepEqual(droppedMetricClaims('Cut build time to 5 minutes.', 'Cut build time from 10 to 5 minutes.'), ['10 minutes']);
  assert.deepEqual(
    droppedMetricClaims('Scaled support to 5 engineers from 3 teams.', 'Scaled support from 3 to 5 engineers across 3 teams.'),
    ['3 engineers'],
  );
  assert.deepEqual(droppedMetricClaims('Cut build time to 5 minutes from 10. Led 4 people.', 'Cut build time from 10 to 5 minutes. Led 4 people.'), []);
  assert.deepEqual(droppedMetricClaims('Cut build time to 5 minutes from 10 using Python.', 'Cut build time from 10 to 5 minutes using Python.'), []);
});

test('the same number next to another word does not keep a metric', () => {
  assert.deepEqual(droppedMetricClaims('Managed engineers across 3 teams.', 'Managed 3 engineers across 3 teams.'), ['3 engineers']);
});
