// tests/jd-years-and-joiner.test.mjs — "3 and 5 years of experience" is two
// bars (an "and" without "between" does not join a range). Only the second
// figure used to be recorded, so the higher figure alone became the gating
// floor and could mark a posting above band.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement, classifyYears } from '../jd-years.mjs';

test('a joined "N and M years" requirement keeps both bars and gates on the lower one', () => {
  const req = parseYearsRequirement('3 and 5 years of experience required');
  assert.equal(req.status, 'stated');
  assert.equal(req.min, 3);
  assert.equal(req.confident, true);
  assert.equal(req.display, '3/5+');
  assert.deepEqual(req.mentions.map((m) => m.floor).sort(), [3, 5]);
  // A candidate with 3 years is in band; the old reading took the 5 alone.
  assert.equal(classifyYears(req, { years: 3, stretchYears: 0 }), 'in');
});

test('a joined wording with no "between" reads each figure as its own bar', () => {
  const req = parseYearsRequirement('Requires 2 and 4 years of experience in sales');
  assert.equal(req.status, 'stated');
  assert.equal(req.min, 2);
  assert.equal(req.display, '2/4+');
});
