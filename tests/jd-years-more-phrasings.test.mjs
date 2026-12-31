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

test('every word in the bare-figure list keeps "Exp." in its sentence', () => {
  // The guard is built from BARE_FIGURE_WORDS, so a spelling the list holds
  // cannot detach the figure. "Preferably Exp. 3 years in sales." used to split
  // after "Exp." and read the 3 as a required minimum.
  for (const lead of ['Preferably', 'Prefer', 'Ideally', 'Desirable', 'Desired', 'Bonus', 'Nice-to-have']) {
    const r = parseYearsRequirement(`${lead} Exp. 3 years in sales.`);
    assert.equal(r.status, 'preferred-only', lead);
    assert.equal(r.mentions[0].quote, `${lead} Exp. 3 years in sales.`, lead);
  }
  // A word that only joins a figure to its cue still ends the sentence there.
  assert.equal(parseYearsRequirement('3 years of exp. Acme was founded in 2010.').status, 'stated');
});

test('"Yr." and "Yrs." before a figure keep the sentence whole', () => {
  // "Yrs." is the same abbreviation as "Exp.": a split after it detached the
  // figure from its cue word and read a preferred 3 as a required minimum.
  for (const lead of ['Preferred', 'Preferably', 'Bonus']) {
    const r = parseYearsRequirement(`${lead} Yrs. 3 years in sales.`);
    assert.equal(r.status, 'preferred-only', lead);
    assert.equal(r.mentions[0].quote, `${lead} Yrs. 3 years in sales.`, lead);
    assert.equal(parseYearsRequirement(`${lead} Yr. 3 years in sales.`).status, 'preferred-only', lead);
  }
  // Without a cue word the figure is stated, and the next sentence still splits.
  assert.equal(parseYearsRequirement('Yrs. 3 years in sales.').status, 'stated');
  const r = parseYearsRequirement('Preferred Yrs. 3 years in sales. Must relocate.');
  assert.equal(r.status, 'preferred-only');
  assert.equal(r.mentions[0].quote, 'Preferred Yrs. 3 years in sales.');
});

test('"Exp." before a figure keeps the sentence whole whatever word precedes it', () => {
  // The cue list only covered the words it named, so "Preferred Work Exp. 5
  // years" split after "Exp." and read the 5 as a required minimum. A figure
  // right after "Exp." now holds the sentence together, like "Yrs." does.
  for (const lead of ['Preferred Work', 'Preferred Industry', 'Preferred Relevant']) {
    const r = parseYearsRequirement(`${lead} Exp. 5 years in sales.`);
    assert.equal(r.status, 'preferred-only', lead);
    assert.equal(r.mentions[0].quote, `${lead} Exp. 5 years in sales.`, lead);
  }
  // No figure after "Exp." still ends the sentence before a new capital.
  assert.equal(parseYearsRequirement('3 years of exp. Acme was founded in 2010.').status, 'stated');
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
