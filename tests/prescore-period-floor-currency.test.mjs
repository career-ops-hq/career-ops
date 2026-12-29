import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

test('a figure followed by "a month", "a week" or "a day" is not an annual figure', () => {
  const floor = profileFloor({ compensation: { currency: 'EUR', minimum: 'EUR 20,000' } });
  for (const text of ['5,000 € a month', '1,200 € a week', '250 € a day']) {
    assert.deepEqual(extractJdComp(text).annual, [], text);
    assert.equal(scoreComp(extractJdComp(text), floor).unknown, true, text);
  }
  assert.equal(extractJdComp('€60,000 a year').annual.length, 1);
});

test('a floor that names its currency by prefix keeps that currency', () => {
  assert.equal(profileFloor({ compensation: { minimum: 'C$100k' } }).currency, 'CAD');
  assert.equal(profileFloor({ compensation: { minimum: 'A$120,000' } }).currency, 'AUD');
  assert.equal(profileFloor({ compensation: { minimum: '100k €' } }).currency, 'EUR');
  assert.equal(profileFloor({ compensation: { minimum: '$100k' } }).currency, 'USD');
});

test('a USD posting is unknown against a C$ floor, not a known miss', () => {
  const floor = profileFloor({ compensation: { minimum: 'C$100k' } });
  const result = scoreComp(extractJdComp('Salary: $90,000 - $95,000 USD'), floor);
  assert.equal(result.unknown, true);
});

test('abbreviated period forms ("per hr", "per mo", "per wk") are not annual', () => {
  for (const text of ['50 € per hr', '5,000 € per mo', '1,200 € per wk']) {
    assert.deepEqual(extractJdComp(text).annual, [], text);
  }
});

test('an explicit rate paid in arrears stays non-annual', () => {
  assert.deepEqual(extractJdComp('Salary €6,000 and paid per month in arrears').annual, []);
  assert.equal(extractJdComp('€60,000 plus a month of paid leave').annual.length, 1);
});

test('a monthly rate followed by a pay qualifier is not annual', () => {
  for (const text of ['€60,000, a month before tax', '$5,000, monthly, before tax', '€5,000, a month gross']) {
    assert.deepEqual(extractJdComp(text).annual, [], text);
  }
  // A cadence that describes some other item still leaves the salary annual.
  assert.equal(extractJdComp('$100,000, plus a monthly stipend').annual.length, 1);
  assert.equal(extractJdComp('€60,000 a year, before tax').annual.length, 1);
});

test('a benefit duration does not make an explicit pay rate non-annual', () => {
  for (const text of ['€60,000 plus a month of paid leave', '€60,000 (a month of paid leave)', '€60,000, a month of paid leave']) {
    assert.equal(extractJdComp(text).annual.length, 1, text);
  }
  // A wrapped explicit rate with a comma-led note still attaches.
  assert.deepEqual(extractJdComp('Salary: $40k (per month, depending on locale)').annual, []);
});

test('cadence tail table: rates stay non-annual, benefit prose stays separate', () => {
  const nonAnnual = [
    '€60,000 a month',
    '€60,000, a month',
    '€60,000, a month before tax',
    '$5,000, monthly, before tax',
    '€5,000, a month gross',
    '€6,000, per month depending on experience',
    '€6,000 per month depending on experience',
    'Salary €6,000 and paid per month in arrears',
    '€60,000 per month, depending on locale',
    'Salary: $40k (per month, depending on locale)',
    'Salary: $40k (per month)',
    '€6,000, per month plus benefits',
    '€6,000, per month, plus benefits',
    'Salary: $40k (per month, plus benefits)',
    '€6,000, per month plus a monthly bonus',
    '€6,000, per month, plus a monthly bonus',
    'Salary: €6,000 (per month, plus a monthly bonus)',
    'Salary: €6,000 (per month plus a monthly bonus)',
    'Salary: €6,000 ((per month) plus a monthly bonus)',
  ];
  for (const text of nonAnnual) assert.deepEqual(extractJdComp(text).annual, [], text);
  const annual = [
    '€60,000 plus a month of paid leave',
    '€60,000, a month of paid leave',
    '€60,000 (a month of paid leave)',
    '€60,000 a year plus a month of paid leave',
    '$100,000, plus a monthly stipend',
    '€60,000 a year, before tax',
    '€60,000 plus a month, paid leave',
    '€60,000 (a month, paid leave)',
  ];
  for (const text of annual) assert.equal(extractJdComp(text).annual.length, 1, text);
});
