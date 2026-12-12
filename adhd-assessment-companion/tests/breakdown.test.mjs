import assert from 'node:assert/strict';
import { test } from 'node:test';

import { breakdownText, keyTermsOf, questionKind } from '../sidepanel/lib/breakdown.js';

test('flags negation words in a selection question', () => {
  const steps = breakdownText('Which of the following is NOT a primary colour?');
  const joined = steps.join('\n');
  assert.match(joined, /pick the best one/);
  assert.match(joined, /contains NOT/);
  assert.match(joined, /no answer is given/);
});

test('detects calculation questions and numbers', () => {
  const steps = breakdownText('How many minutes are in 2.5 hours?');
  const joined = steps.join('\n');
  assert.match(joined, /calculation question/);
  assert.match(joined, /2\.5/);
});

test('a long describe question is explanation kind, not selection kind', () => {
  const text =
    'Describe the process by which water moves from the surface of the earth into the atmosphere through evaporation and then forms clouds that eventually return water to the surface as precipitation over land and sea.';
  assert.equal(questionKind(text), 'an explanation question');
  assert.match(breakdownText(text).join('\n'), /One part is long/);
});

test('keyTermsOf de-duplicates across cases and drops stop words', () => {
  const terms = keyTermsOf('Describe water. Water describe surface atmosphere clouds earth.');
  const lowers = terms.map((term) => term.toLowerCase());
  assert.equal(new Set(lowers).size, lowers.length);
  assert.ok(!lowers.includes('the'));
});

test('empty input yields no steps', () => {
  assert.deepEqual(breakdownText('   '), []);
});

test('breakdown never states a chosen option', () => {
  const joined = breakdownText('What is the capital of France?').join('\n');
  assert.doesNotMatch(joined, /correct (option|answer) is/i);
});
