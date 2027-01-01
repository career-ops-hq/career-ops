import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

const floor = profileFloor({ compensation: { minimum: '$200,000', currency: 'USD' } });

test('a cadence word after a sentence end does not make a yearly range non-annual', () => {
  for (const text of [
    'Salary range: $135,000 - $150,000.',
    'Salary range: $135,000 - $150,000. Free daily lunch.',
    'Hybrid, 3 days per week in the office. Salary range: $135,000 - $150,000.',
    'You will run monthly reviews with the team. Salary range: $135,000 - $150,000.',
  ]) {
    const r = scoreComp(extractJdComp(text), floor);
    assert.equal(r.score, 1, text);
  }
});

test('a cadence word in the same sentence still marks the rate non-annual', () => {
  assert.equal(scoreComp(extractJdComp('Salary: $12,000 per month.'), floor).score, 4);
});
