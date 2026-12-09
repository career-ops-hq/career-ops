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
