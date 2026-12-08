import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

const variants = {
  'non-breaking hyphen': '\u2011',
  'hyphen': '\u2010',
  'figure dash': '\u2012',
  'minus sign': '\u2212',
  'fullwidth hyphen-minus': '\uFF0D',
};

for (const [name, ch] of Object.entries(variants)) {
  test(`a range joined by a ${name} reads as a range`, () => {
    const req = parseYearsRequirement(`3${ch}5 years of experience`);
    assert.equal(req.min, 3);
    assert.equal(req.max, 5);
    assert.equal(req.display, '3-5');
  });
}

test('spaced variant dash and a list item both read as a range', () => {
  const req = parseYearsRequirement('<ul><li>4 \u2212 6 years of relevant experience</li></ul>');
  assert.equal(req.min, 4);
  assert.equal(req.max, 6);
});

test('a plain hyphen range is unchanged', () => {
  const req = parseYearsRequirement('3-5 years of experience');
  assert.equal(req.display, '3-5');
});

test('fullwidth digits read as the same range', () => {
  const req = parseYearsRequirement('\uFF13-\uFF15 years of experience');
  assert.equal(req.display, '3-5');
});
