import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDates } from '../cv-title-check.mjs';
import { parseExperienceStart } from '../cv-experience-order.mjs';

for (const [name, ch] of [['non-breaking hyphen', '\u2011'], ['hyphen', '\u2010'], ['figure dash', '\u2012'], ['horizontal bar', '\u2015'], ['minus sign', '\u2212']]) {
  test(`normalizeDates reads a ${name} as the range dash`, () => {
    assert.equal(normalizeDates(`Jan 2021 ${ch} Present`), normalizeDates('Jan 2021 - Present'));
    assert.equal(normalizeDates(`2020${ch}2024`), '2020-2024');
  });
  test(`parseExperienceStart reads "Jun ${name} Aug 2022" as starting in June`, () => {
    assert.deepEqual(parseExperienceStart(`Jun ${ch} Aug 2022`), { year: 2022, month: 6 });
  });
}

test('a range that crosses New Year keeps the earlier year for any dash', () => {
  assert.deepEqual(parseExperienceStart('Nov \u2212 Feb 2023'), { year: 2022, month: 11 });
});

test('the existing dashes are unchanged', () => {
  assert.equal(normalizeDates('Jan 2021 \u2013 Present'), 'm01 2021-present');
  assert.deepEqual(parseExperienceStart('Jun \u2013 Aug 2022'), { year: 2022, month: 6 });
});
