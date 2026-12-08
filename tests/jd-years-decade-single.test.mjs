import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

const read = (text) => parseYearsRequirement(text);

// A decade is ten years.
for (const [text, min] of [
  ['a decade of experience', 10],
  ['Over a decade of experience in finance', 10],
  ['One decade of relevant experience', 10],
  ['2 decades of experience', 20],
  ['two decades of experience in banking', 20],
  ['2+ decades of experience', 20],
  ['half a decade of experience', 5],
  ['Requirements:\n- A decade of experience in security engineering', 10],
]) {
  test(`decade phrasing is read: ${JSON.stringify(text)}`, () => {
    const r = read(text);
    assert.equal(r.status, 'stated');
    assert.equal(r.min, min);
    assert.equal(r.confident, true);
  });
}

for (const text of [
  'a decade ago we started',
  'built over a decade',
  'Experience in the last decade',
  'Over the past decade we grew',
  'a decade of data experience',
  'decades of experience',
]) {
  test(`a decade that is not a bar stays unread: ${JSON.stringify(text)}`, () => {
    assert.equal(read(text).status, 'none');
  });
}

test('a preferred decade is preferred only', () => {
  const r = read('Preferred:\n- A decade of experience in fintech');
  assert.equal(r.status, 'preferred-only');
  assert.equal(r.display, 'pref 10+');
});

test('a decade with a lower required bar gates on the lower one', () => {
  const r = read('3+ years of experience required, a decade of experience preferred');
  assert.equal(r.min, 3);
});

// "a year" alone on a short line used to read as a section heading, because a
// single year was not counted as a figure.
for (const text of [
  'A year of relevant experience',
  'a year of experience required',
  '- A year of experience',
  'at least a year of experience',
]) {
  test(`a single year on a short line is a bar: ${JSON.stringify(text)}`, () => {
    const r = read(text);
    assert.equal(r.status, 'stated');
    assert.equal(r.min, 1);
  });
}

test('a single year does not stop a heading from being one', () => {
  const r = read('Preferred qualifications:\n- A year of experience with Kubernetes');
  assert.notEqual(r.status, 'stated');
});

// "Exp." is an abbreviation: the stop after it does not end the sentence, so
// the figure keeps the experience word that makes it a bar.
for (const [text, min] of [
  ['Exp. 3-5 years', 3],
  ['Exp.: 5 years', 5],
  ['Preferred Exp. 6 years in fintech. Required: 2 years of experience', 2],
]) {
  test(`"Exp." does not split the sentence: ${JSON.stringify(text)}`, () => {
    const r = read(text);
    assert.equal(r.status, 'stated');
    assert.equal(r.min, min);
  });
}
