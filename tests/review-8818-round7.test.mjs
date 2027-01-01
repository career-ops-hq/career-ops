import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';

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

test('prescore: the raised exemption needs a pay label in the same clause', () => {
  const mixed = extractJdComp('Base ₹8 LPA. We raised to INR 10 crore from investors.');
  const byValue = Object.fromEntries(mixed.annual.map((h) => [h.min, h.nonSalary]));
  assert.equal(byValue[800000], false);
  assert.equal(byValue[100000000], true);
  for (const jd of ['We raised to $10M from investors.', 'Investors raised to INR 10 crore.']) {
    for (const hit of extractJdComp(jd).annual) assert.equal(hit.nonSalary, true, jd);
  }
  for (const jd of ['Salary raised to INR 8 LPA.', 'Base pay raised to $90,000.']) {
    for (const hit of extractJdComp(jd).annual) assert.equal(hit.nonSalary, false, jd);
  }
});

test('prescore: the pay label must govern the raised revision', () => {
  const mixed = extractJdComp('Base ₹8 LPA, we raised to INR 10 crore from investors.');
  const byValue = Object.fromEntries(mixed.annual.map((h) => [h.min, h.nonSalary]));
  assert.equal(byValue[800000], false);
  assert.equal(byValue[100000000], true);
  for (const jd of ['Compensation raised to INR 8 LPA.', 'Base pay was raised to INR 8 LPA.', 'Salary raised to INR 8 LPA.']) {
    for (const hit of extractJdComp(jd).annual) assert.equal(hit.nonSalary, false, jd);
  }
  for (const hit of extractJdComp('We raised to INR 10 crore.').annual) assert.equal(hit.nonSalary, true);
});

test('prescore: a revised salary stays salary after an explicit previous amount', () => {
  for (const jd of [
    'Salary ₹8 LPA was raised to ₹18 LPA.',
    'Base ₹8 LPA, raised to ₹10 LPA.',
    'Salary raised from ₹8 LPA to ₹10 LPA.',
  ]) {
    const hits = extractJdComp(jd).annual;
    assert.ok(hits.length > 0, jd);
    for (const hit of hits) assert.equal(hit.nonSalary, false, jd);
  }
  for (const jd of [
    'Base ₹8 LPA, we raised to INR 10 crore from investors.',
    'Base ₹8 LPA. The company raised to ₹10 LPA from investors.',
  ]) {
    const hits = Object.fromEntries(extractJdComp(jd).annual.map((h) => [h.min, h.nonSalary]));
    assert.equal(hits[800000], false, jd);
    const funding = Object.entries(hits).filter(([value]) => Number(value) !== 800000);
    for (const [, ns] of funding) assert.equal(ns, true, jd);
  }
});

test('prescore: the revised figure scores against the floor', () => {
  const floor = profileFloor({ compensation: { currency: 'INR', minimum: '1500000' } });
  assert.equal(scoreComp(extractJdComp('Salary ₹8 LPA was raised to ₹18 LPA.'), floor).score, 5);
  assert.equal(scoreComp(extractJdComp('Base ₹8 LPA, we raised to INR 10 crore from investors.'), floor).score, 1);
});

test('prescore: a modifier inside the salary phrase is not a company subject', () => {
  for (const jd of ['Salary for our team raised to ₹8 LPA.', 'Our team salary was raised to ₹8 LPA.', 'Base pay for the team raised to ₹8 LPA.']) {
    const hits = extractJdComp(jd).annual;
    assert.ok(hits.length > 0, jd);
    for (const hit of hits) assert.equal(hit.nonSalary, false, jd);
  }
  const floor = profileFloor({ compensation: { currency: 'INR', minimum: '1500000' } });
  assert.equal(scoreComp(extractJdComp('Salary for our team raised to ₹8 LPA.'), floor).score, 1);
  for (const jd of [
    'Base ₹8 LPA, we raised to INR 10 crore.',
    'Base ₹8 LPA, our team raised to INR 10 crore.',
    'Base ₹8 LPA. The company raised to ₹10 LPA.',
    'Salary ₹8 LPA, investors raised to ₹10 crore.',
  ]) {
    const hits = Object.entries(Object.fromEntries(extractJdComp(jd).annual.map((h) => [h.min, h.nonSalary]))).filter(([value]) => Number(value) !== 800000);
    for (const [, ns] of hits) assert.equal(ns, true, jd);
  }
});

test('prescore: a revision clause has no subject, whatever modifiers it carries', () => {
  const floor = profileFloor({ compensation: { currency: 'INR', minimum: '1500000' } });
  const salaryOf = (jd) => extractJdComp(jd).annual.filter((h) => h.min !== 800000);
  for (const jd of [
    'Base ₹8 LPA is hereby raised to ₹18 LPA.',
    'Base ₹8 LPA, sharply raised to ₹18 LPA.',
    'Base ₹8 LPA now sharply raised to ₹18 LPA.',
    'Salary for our team raised to ₹18 LPA.',
  ]) {
    for (const hit of salaryOf(jd)) assert.equal(hit.nonSalary, false, jd);
  }
  assert.equal(scoreComp(extractJdComp('Base ₹8 LPA is hereby raised to ₹18 LPA.'), floor).score, 5);
  for (const jd of [
    'Salary negotiable after we raised to ₹10 crore.',
    'Salary negotiable, we raised to ₹10 crore.',
    'Salary we raised to ₹10 crore.',
    'Base ₹8 LPA, our team sharply raised to INR 10 crore.',
    'Base ₹8 LPA when investors raised to ₹10 crore.',
  ]) {
    for (const hit of salaryOf(jd)) assert.equal(hit.nonSalary, true, jd);
  }
});

test('prescore: "after tax" and "before tax" are salary modifiers, not clause boundaries', () => {
  for (const jd of ['Salary after tax raised to ₹18 LPA.', 'Base before tax was raised to ₹18 LPA.', 'Base after deductions raised to ₹18 LPA.']) {
    const hits = extractJdComp(jd).annual;
    assert.ok(hits.length > 0, jd);
    for (const hit of hits) assert.equal(hit.nonSalary, false, jd);
  }
  for (const jd of ['Salary negotiable after we raised to ₹10 crore.', 'Salary negotiable after the round raised to ₹10 crore.', 'Base before our team raised to ₹10 crore.']) {
    for (const hit of extractJdComp(jd).annual) assert.equal(hit.nonSalary, true, jd);
  }
});

test('prescore: after/before open a clause unless a pay noun follows', () => {
  for (const jd of ['Salary set after Acme raised to ₹10 crore.', 'Salary negotiable after the round raised to ₹10 crore.', 'Salary before Initech raised to ₹10 crore.']) {
    for (const hit of extractJdComp(jd).annual) assert.equal(hit.nonSalary, true, jd);
  }
  for (const jd of ['Salary after tax raised to ₹18 LPA.', 'Base before deductions raised to ₹18 LPA.', 'Salary after probation was raised to ₹18 LPA.']) {
    const hits = extractJdComp(jd).annual;
    assert.ok(hits.length > 0, jd);
    for (const hit of hits) assert.equal(hit.nonSalary, false, jd);
  }
});

test('prescore: qualified pay modifiers after "after" keep a revision salary', () => {
  for (const jd of ['Salary after annual review raised to ₹18 LPA.', 'Base after yearly review raised to ₹18 LPA.', 'Salary before the annual review raised to ₹18 LPA.', 'Salary after our annual review raised to ₹18 LPA.', 'Salary after the tax raised to ₹18 LPA.']) {
    const hits = extractJdComp(jd).annual;
    assert.ok(hits.length > 0, jd);
    for (const hit of hits) assert.equal(hit.nonSalary, false, jd);
  }
  for (const jd of ['Salary set after Acme raised to ₹10 crore.', 'Salary after annual Acme raised to ₹10 crore.', 'Salary after the round raised to ₹10 crore.', 'Salary after the Acme annual review raised to ₹10 crore.']) {
    for (const hit of extractJdComp(jd).annual) assert.equal(hit.nonSalary, true, jd);
  }
});
