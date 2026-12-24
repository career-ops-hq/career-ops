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
  // main reads a bare plural as a floor of two decades, the smallest honest
  // reading, so this branch follows it instead of leaving the figure unread.
  ['decades of experience', 20],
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

// A decade range keeps both ends.
for (const [text, min, max] of [
  ['1-2 decades of experience', 10, 20],
  ['1 to 2 decades of experience', 10, 20],
  ['2-3 decades of experience', 20, 30],
]) {
  test(`decade range is read: ${JSON.stringify(text)}`, () => {
    const r = read(text);
    assert.equal(r.status, 'stated');
    assert.equal(r.min, min);
    assert.equal(r.max, max);
  });
}

test('a preferred decade does not erase the required years before it', () => {
  for (const text of [
    '3 years of experience, a decade of experience preferred',
    '3 years of experience required, two decades of experience preferred',
    '3 years of experience, a year of Rust experience preferred',
  ]) {
    const r = read(text);
    assert.equal(r.status, 'stated', text);
    assert.equal(r.min, 3, text);
  }
});

test('a capitalised company sentence after "exp." starts a new sentence', () => {
  const r = read('3 years of exp. Founded in 2010.');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 3);
  // "exp." followed by a requirement word still continues the sentence.
  assert.equal(read('5 years exp. Required').min, 5);
});

test('year, single-year and decade mentions are read in textual order', () => {
  // The degree alternative owns the first bar whatever its unit, so the later
  // "5 years" is the overall one.
  let r = read('A degree or a decade of experience, or 5 years of experience with a master\'s');
  assert.equal(r.min, 5);
  r = read('Bachelor\'s degree or a year of experience, or 5 years of experience');
  assert.equal(r.min, 5);
});

test('an em-dash decade range keeps both ends', () => {
  const r = read('Requirements:\n1—2 decades of experience');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 10);
  assert.equal(r.max, 20);
});

test('decade ranges take the same separators as year ranges', () => {
  // main reads a bare "and" as the later figure only, and only a "between"
  // phrase joins both ends, so this branch follows that instead of asserting a
  // range for "1 and 2 decades".
  for (const t of ['1 through 2 decades of experience', '1 thru 2 decades of experience', '1~2 decades of experience']) {
    const r = read(t);
    assert.equal(r.min, 10, t);
    assert.equal(r.max, 20, t);
  }
  assert.equal(read('1 and 2 decades of experience').min, 20);
});
