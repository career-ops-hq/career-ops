import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';
import { classifyTier } from '../classify-tier.mjs';
import { extractJdComp } from '../prescore.mjs';

const figs = (t) => extractJdComp(t).annual.filter((x) => !x.nonSalary).map((x) => [x.min, x.max]);

test('a preferred figure with its year unit left off keeps the required figure', () => {
  for (const [text, min] of [
    ['10+ years of experience (15+ preferred)', 10],
    ['5 years of experience, ideally 8', 5],
    ['5 years (8 preferred) of experience in sales', 5],
    ['5+ years of experience (8+ preferred)', 5],
  ]) {
    const r = parseYearsRequirement(text);
    assert.equal(r.status, 'stated', text);
    assert.equal(r.min, min, text);
  }
  assert.equal(parseYearsRequirement('Preferred: a year abroad, 5 years of experience').status, 'preferred-only');
});

test('the programme exception covers early career, new grad and working student', () => {
  for (const prefix of ['Early Career', 'Early-Career', 'New Grad', 'Working Student']) {
    assert.equal(classifyTier(`${prefix} Program Director`), 'senior', prefix);
  }
  assert.equal(classifyTier('Early Career Software Engineer'), 'entry');
  assert.equal(classifyTier('New Grad Software Engineer'), 'entry');
});

test('company funding and revenue figures are not a salary band', () => {
  assert.deepEqual(figs('We have raised ₹10 crore in funding.'), []);
  assert.deepEqual(figs('Base ₹8 LPA. We raised ₹10 crore.'), [[800_000, 800_000]]);
  assert.deepEqual(figs('Salary: ₹18 lakh'), [[1_800_000, 1_800_000]]);
});

test('long whitespace runs after a currency figure stay fast', () => {
  for (const t of ['₹18', '₹18 -', '10 lakh -', '$80 k -', '75 000 ']) {
    const input = t + ' '.repeat(16000) + 'x';
    const start = performance.now();
    extractJdComp(input);
    assert.ok(performance.now() - start < 250, `${t.trim()} took ${performance.now() - start}ms`);
  }
});
