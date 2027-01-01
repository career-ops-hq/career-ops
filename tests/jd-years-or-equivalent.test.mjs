import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

const bar = (text) => {
  const r = parseYearsRequirement(text);
  return { status: r.status, min: r.min, confident: r.confident, display: r.display };
};

test('an "or equivalent" tail keeps the years bar, and never as a hard one (#9784)', () => {
  const soft = { status: 'stated', min: 5, confident: false, display: '5+ or equivalent' };
  for (const text of [
    '5 years of experience or equivalent',
    '5+ years of experience or equivalent',
    'Requires 5 years of experience or equivalent.',
    '5 years experience or equivalent',
    "5 years' experience or equivalent",
    '5+ years of experience, or equivalent',
    '5+ years of experience (or equivalent)',
    '5 years of experience or an equivalent',
    '5 years of work or equivalent experience',
    '5 years of experience or equivalent education',
    '5+ years of experience in sales and marketing or equivalent',
    '5+ years of relevant, hands-on experience or equivalent',
    '5+ years of experience or equivalent, plus fluent English',
    "Bachelor's degree and 5+ years of experience, or equivalent",
    '5+ years of experience or equivalent work experience in a related field',
    '5+ years of experience or equivalent experience required',
    '5+ years of experience or equivalent practical experience in a similar role',
    '5+ years of experience or equivalent in a related field, and fluent English',
    '5+ years of experience in sales and marketing or equivalent experience in a similar role.',
  ]) assert.deepEqual(bar(text), soft, text);
});

test('an "or equivalent" that belongs to something else leaves the bar hard', () => {
  const hard = { status: 'stated', min: 5, confident: true, display: '5+' };
  for (const text of [
    "Bachelor's degree or equivalent, 5+ years of experience",
    "Bachelor's degree or equivalent and 5+ years of experience",
    "5+ years of experience and a Bachelor's degree or equivalent",
    '5+ years of experience, BS in Computer Science or equivalent',
    '5+ years of experience; degree or equivalent',
    '5+ years of experience. Degree or equivalent.',
    '5+ years of experience\n- High school diploma or equivalent',
    '5+ years of experience, CPA or equivalent',
    '5+ years of experience and fluent English or equivalent',
    '5+ years of experience, including 6 months of experience or equivalent',
    '5+ years of experience in finance and a CPA or equivalent',
    '5+ years of experience in finance, plus an MBA or equivalent',
    '5+ years of experience in finance with a CPA or equivalent',
    '5+ years of experience in enterprise sales and a proven record of closing deals or equivalent',
    "5+ years of experience and a Bachelor's degree or equivalent in a related field",
    '5+ years of experience, CPA or equivalent qualification in accounting',
  ]) assert.deepEqual(bar(text), hard, text);
});

test('"years of equivalent experience" is still a degree substitute', () => {
  assert.equal(parseYearsRequirement('4 years of equivalent experience').status, 'none');
  assert.equal(parseYearsRequirement('4 years of relevant equivalent experience').status, 'none');
  assert.equal(parseYearsRequirement('Bachelor degree or 4 years of equivalent experience').status, 'none');
  assert.equal(parseYearsRequirement("4 years of experience equivalent to a bachelor's degree").status, 'none');
});
