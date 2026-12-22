// tests/jd-years-or-equivalent.test.mjs — #9784: a plain years bar that ends
// in "or equivalent" is a requirement, not a degree substitute. Only an
// "equivalent" that qualifies the years themselves ("4 years of equivalent
// experience") makes the bar a substitute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

const bar = (text) => {
  const r = parseYearsRequirement(text);
  return { status: r.status, min: r.min, display: r.display };
};

test('"N years of experience or equivalent" keeps its bar', () => {
  for (const s of [
    '5 years of experience or equivalent',
    '5+ years of experience or equivalent',
    'Requires 5 years of experience or equivalent.',
    '5 years experience or equivalent',
    '5 years of related experience or equivalent',
  ]) {
    assert.deepEqual(bar(s), { status: 'stated', min: 5, display: '5+' }, s);
  }
});

test('the "or equivalent" tail reads the same with or without a comma or article', () => {
  const plain = bar('5 years of experience or equivalent');
  assert.deepEqual(bar('5 years of experience, or equivalent'), plain);
  assert.deepEqual(bar('5 years of experience or an equivalent'), plain);
});

test('"work or equivalent experience" is a bar, not a substitute', () => {
  assert.deepEqual(bar('3 years of work or equivalent experience'), { status: 'stated', min: 3, display: '3+' });
});

test('years of equivalent experience still stand in for a degree', () => {
  for (const s of [
    'Bachelor’s degree or 4 years of equivalent experience.',
    "4 years' equivalent experience",
    '4 years of relevant equivalent experience',
    "Bachelor's degree, or 4 years of directly equivalent experience",
    "Bachelor's degree or 4 years of experience or equivalent",
  ]) {
    const r = parseYearsRequirement(s);
    assert.equal(r.status, 'none', s);
    assert.equal(r.mentions[0]?.scope, 'degree-substitute', s);
  }
});
