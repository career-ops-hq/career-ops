import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';

const floor = profileFloor({ compensation: { currency: 'INR', minimum: '2500000' } });

test('an LPA band written with "between ... and" is quoted as written in the evidence', () => {
  const comp = extractJdComp('Salary between 18 and 20 LPA');
  assert.equal(comp.annual[0].raw, '18 and 20 LPA');
  const result = scoreComp(comp, floor);
  assert.ok(result.evidence.includes('"18 and 20 LPA"'), result.evidence);
  assert.ok(!/18 -\s+20/.test(result.evidence), result.evidence);
});

test('a plus sign and other LPA wording survive in the evidence', () => {
  assert.equal(extractJdComp('Salary 18 to 20 LPA').annual[0].raw, '18 to 20 LPA');
  assert.equal(extractJdComp('Salary 18 LPA+').annual[0].raw, '18 LPA+');
});

test('a non-annual LPA figure keeps the original wording of a between band', () => {
  const comp = extractJdComp('Salary between 1 and 2 LPA per month');
  assert.equal(comp.nonAnnual.raw, '1 and 2 LPA');
  assert.equal(scoreComp(comp, floor).unknown, true);
});
