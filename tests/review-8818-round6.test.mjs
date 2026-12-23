import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';

test('a salary revision "raised to" is pay, not company funding', () => {
  const floor = profileFloor({ compensation: { minimum: '15 LPA' } });
  const revised = scoreComp(extractJdComp('Salary raised to ₹8 LPA.'), floor);
  assert.equal(revised.score, 1);
  assert.equal(revised.unknown, false);
  // company capital is still not the band
  for (const jd of ['We raised ₹10 crore in funding.', 'We raised $10 million in Series A.']) {
    assert.equal(extractJdComp(jd).annual.every((x) => x.nonSalary), true, jd);
  }
  const funding = scoreComp(extractJdComp('We raised ₹10 crore in funding.'), floor);
  assert.equal(funding.unknown, true);
});
