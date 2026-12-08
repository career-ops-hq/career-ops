import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';
import { classifyTier } from '../classify-tier.mjs';
import { extractJdComp } from '../prescore.mjs';

const figs = (t) => extractJdComp(t).annual.map((x) => [x.min, x.max]);

test('a preferred cue is not taken by a clause whose figure is not experience', () => {
  const r = parseYearsRequirement('Preferred: a year abroad, 5 years of experience');
  assert.equal(r.status, 'preferred-only');
  assert.equal(r.mentions[0].floor, 5);
  // a cue in the clause of its own experience figure still belongs to that figure
  const s = parseYearsRequirement('Preferred: 2 years of experience, 5 years of experience required');
  assert.equal(s.status, 'stated');
  assert.equal(s.min, 5);
});

test('"Stagiaire" leading an associate title is an internship', () => {
  assert.equal(classifyTier('Stagiaire, Associate Director'), 'intern');
  assert.equal(classifyTier('Intern, Associate Dean of Student Life'), 'intern');
  assert.equal(classifyTier('Associate Director'), 'senior');
});

test('a leading decimal is read as a fraction, "Rs.5" stays the rupee abbreviation', () => {
  assert.deepEqual(figs('CTC .5 crore per annum'), [[5_000_000, 5_000_000]]);
  assert.deepEqual(figs('₹.5 crore'), [[5_000_000, 5_000_000]]);
  assert.deepEqual(figs('Rs.5 crore'), [[50_000_000, 50_000_000]]);
  assert.deepEqual(figs('3.5 lakh per annum'), [[350_000, 350_000]]);
});

test('a lakh range keeps both bounds when each side has a unit', () => {
  assert.deepEqual(figs('₹10 lakh - 25 lakh'), [[1_000_000, 2_500_000]]);
  assert.deepEqual(figs('₹10 lakh - ₹25 lakh'), [[1_000_000, 2_500_000]]);
  assert.deepEqual(figs('10 lakh - 2 crore per annum'), [[1_000_000, 20_000_000]]);
});

test('a currency symbol on the second LPA bound keeps the lower bound', () => {
  assert.deepEqual(figs('₹10 - ₹15 LPA'), [[1_000_000, 1_500_000]]);
  assert.deepEqual(figs('₹10-₹15 LPA'), [[1_000_000, 1_500_000]]);
  assert.deepEqual(figs('10 - 15 LPA'), [[1_000_000, 1_500_000]]);
});

test('"annually active users" is a metric, not a salary', () => {
  assert.deepEqual(figs('15 lakh annually active users'), []);
  assert.deepEqual(figs('Rs 15 lakh annually'), [[1_500_000, 1_500_000]]);
});
