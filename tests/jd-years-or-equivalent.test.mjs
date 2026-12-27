import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

const bar = (text) => {
  const r = parseYearsRequirement(text);
  return { status: r.status, min: r.min, display: r.display };
};

test('an "or equivalent" tail keeps the years bar (#9784)', () => {
  const stated = { status: 'stated', min: 5, display: '5+' };
  assert.deepEqual(bar('5 years of experience or equivalent'), stated);
  assert.deepEqual(bar('5+ years of experience or equivalent'), stated);
  assert.deepEqual(bar('Requires 5 years of experience or equivalent.'), stated);
  assert.deepEqual(bar('5 years experience or equivalent'), stated);
});

test('"years of equivalent experience" is still a degree substitute', () => {
  assert.equal(parseYearsRequirement('4 years of equivalent experience').status, 'none');
  assert.equal(parseYearsRequirement('4 years of relevant equivalent experience').status, 'none');
  assert.equal(parseYearsRequirement('Bachelor degree or 4 years of equivalent experience').status, 'none');
  assert.equal(parseYearsRequirement("4 years of experience equivalent to a bachelor's degree").status, 'none');
});
