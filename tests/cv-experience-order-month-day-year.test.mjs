import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExperienceStart } from '../cv-experience-order.mjs';

for (const [period, expected] of [
  ['Jan 1, 2021', { year: 2021, month: 1 }],
  ['March 15th 2021 - Present', { year: 2021, month: 3 }],
  ['Sep. 2, 2020 - Jun 2021', { year: 2020, month: 9 }],
  ['Jan 2021', { year: 2021, month: 1 }],
  ['1 Jan 2021', { year: 2021, month: 1 }],
  ['Summer 2021', { year: 2021, month: null }],
]) {
  test(`parseExperienceStart reads "${period}"`, () => {
    assert.deepEqual(parseExperienceStart(period), expected);
  });
}

test('a day-bearing range starts in its first month', () => {
  const r = parseExperienceStart('Jun 1 - Aug 31 2022');
  assert.deepEqual(r, { year: 2022, month: 6 });
  const crossed = parseExperienceStart('Nov 1, 2022 - Feb 28 2023');
  assert.deepEqual(crossed, { year: 2022, month: 11 });
});

test('a single day-bearing date keeps its month', () => {
  assert.deepEqual(parseExperienceStart('Jan 1, 2021'), { year: 2021, month: 1 });
});

test('a one-sided day range still starts in its first month', () => {
  assert.deepEqual(parseExperienceStart('Jun 1 - Aug 2022'), { year: 2022, month: 6 });
  assert.deepEqual(parseExperienceStart('Jun - Aug 31 2022'), { year: 2022, month: 6 });
});
