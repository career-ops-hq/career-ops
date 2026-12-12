import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

const bar = (text) => {
  const r = parseYearsRequirement(text);
  return { min: r.min, max: r.max, display: r.display };
};

test('"no less than" and "not less than" are floors, not ceilings', () => {
  assert.deepEqual(bar('No less than 5 years of experience'), { min: 5, max: null, display: '5+' });
  assert.deepEqual(bar('Not less than 3 years of experience'), { min: 3, max: null, display: '3+' });
});

test('"less than" and "fewer than" stay ceilings', () => {
  assert.equal(parseYearsRequirement('Less than 2 years of experience').min, null);
  assert.equal(parseYearsRequirement('Fewer than 4 years of experience').min, null);
});

test('"through" and "thru" join a range', () => {
  assert.deepEqual(bar('3 through 5 years of experience'), { min: 3, max: 5, display: '3-5' });
  assert.deepEqual(bar('3 thru 5 years experience'), { min: 3, max: 5, display: '3-5' });
});

test('a decimal comma reads as a decimal point', () => {
  assert.deepEqual(bar('1,5 years of experience'), { min: 1.5, max: null, display: '1.5+' });
  assert.deepEqual(bar('2.5 years of experience'), { min: 2.5, max: null, display: '2.5+' });
});

test('a thousands-style or listed number is not read as a decimal', () => {
  assert.equal(parseYearsRequirement('1,500 years of experience').min, null);
});

test('a range that starts in months and ends in years keeps both ends', () => {
  assert.deepEqual(bar('6 months to 1 year of experience'), { min: 0.5, max: 1, display: '0.5-1' });
  assert.deepEqual(bar('6 months - 1 year of experience'), { min: 0.5, max: 1, display: '0.5-1' });
});

test('the quote of a mixed-unit range is the sentence as written', () => {
  const r = parseYearsRequirement('Requires 6 months to 1 year of experience.');
  assert.ok(r.mentions[0].quote.includes('6 months to 1 year'));
});

test('plain forms are unchanged', () => {
  assert.deepEqual(bar('3-5 years of experience'), { min: 3, max: 5, display: '3-5' });
  assert.deepEqual(bar('6-12 months of experience'), { min: 0.5, max: 1, display: '0.5-1' });
  assert.deepEqual(bar('at least 5 years of experience'), { min: 5, max: null, display: '5+' });
});

test('review follow-ups: preferably figure, decimal comma, trailing Exp.', () => {
  // The required minimum survives a "preferably N+" tail.
  const a = parseYearsRequirement('3 years of experience, preferably 5+');
  assert.equal(a.min, 3);
  assert.notEqual(a.status, 'preferred-only');
  // A decimal comma is one figure in one clause, so the trailing preferred
  // cue still belongs to it.
  const b = parseYearsRequirement('1,5 years of experience preferred');
  assert.equal(b.status, 'preferred-only');
  assert.equal(b.display, 'pref 1.5+');
  // A trailing "Exp." ends the sentence before a new capitalized one.
  const c = parseYearsRequirement('3 years of exp. Acme was founded in 2010.');
  assert.equal(c.status, 'stated');
  assert.equal(c.min, 3);
});

test('a cue word before "Exp." keeps the sentence whole', () => {
  const r = parseYearsRequirement('Preferred Exp. 3 years in sales.');
  assert.equal(r.status, 'preferred-only');
  const r2 = parseYearsRequirement('3 years of exp. Acme was founded in 2010.');
  assert.equal(r2.status, 'stated');
});

test('more cue words before "Exp." keep the sentence whole', () => {
  assert.equal(parseYearsRequirement('Bonus Exp. 3 years.').status, 'preferred-only');
  assert.equal(parseYearsRequirement('Nice-to-have Exp. 3 years.').status, 'preferred-only');
});

test('"half of a decade" is five years', () => {
  const r = parseYearsRequirement('half of a decade of experience');
  assert.equal(r.min, 5);
});

test('a preferred figure in its own clause does not take the required minimum', () => {
  const r = parseYearsRequirement('3 years of experience, preferably 5+ in fintech.');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 3);
});

test('a non-experience figure does not take the preferred cue', () => {
  const r = parseYearsRequirement('Preferred: 1 year abroad, 5 years of experience.');
  assert.equal(r.status, 'preferred-only');
  assert.equal(r.mentions[0].floor, 5);
  assert.equal(r.mentions[0].kind, 'preferred');
});

test('the unit check attaches to the cue-adjacent figure, not the clause', () => {
  const r = parseYearsRequirement('3 years of experience, preferably 5+ including 1 year abroad.');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 3);
});

test('a decimal-comma or range tail keeps the cue with its time span', () => {
  for (const s of ['Preferred: 1,5 years abroad, 5 years of experience.', 'Preferred: 1-2 years abroad, 5 years of experience.']) {
    const r = parseYearsRequirement(s);
    assert.equal(r.status, 'preferred-only', s);
    assert.equal(r.mentions[0].floor, 5, s);
  }
});
