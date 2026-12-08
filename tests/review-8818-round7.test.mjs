import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp } from '../prescore.mjs';

// CodeRabbit round 7: "raised to date" is still company capital; only a
// "raised to <figure>" pay revision should skip the funding label.
test('prescore: "raised to date" funding is non-salary capital', () => {
  for (const jd of [
    'We raised to date $10M from investors.',
    'Total raised to date: $25M. Series B.',
  ]) {
    const comp = extractJdComp(jd);
    assert.ok(comp.annual.length > 0, `expected a figure in: ${jd}`);
    for (const hit of comp.annual) {
      assert.equal(hit.nonSalary, true, `funding figure labelled salary in: ${jd}`);
    }
  }
});

test('prescore: "raised to <figure>" pay revision stays salary', () => {
  const comp = extractJdComp('Salary raised to ₹8 LPA.');
  assert.ok(comp.annual.length > 0);
  for (const hit of comp.annual) {
    assert.equal(hit.nonSalary, false, 'pay revision mislabelled as company capital');
  }
});

test('prescore: plain "raised" funding stays non-salary', () => {
  const comp = extractJdComp('We raised ₹10 crore in funding.');
  for (const hit of comp.annual) {
    assert.equal(hit.nonSalary, true);
  }
});

test('prescore: a currency word before the figure keeps a pay revision salary', () => {
  for (const jd of ['Salary raised to INR 8 LPA.', 'Salary raised to Rs 8 LPA.', 'Salary raised to USD $90,000 a year.']) {
    const comp = extractJdComp(jd);
    assert.ok(comp.annual.length > 0, jd);
    for (const hit of comp.annual) assert.equal(hit.nonSalary, false, jd);
  }
  const funding = extractJdComp('We raised to date INR 10 crore from investors.');
  for (const hit of funding.annual) assert.equal(hit.nonSalary, true);
});
