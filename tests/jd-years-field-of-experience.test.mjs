// tests/jd-years-field-of-experience.test.mjs: "5+ years of data engineering experience" is a
// requirement; "5 years of service" is not.
//
// Run:  node --test tests/jd-years-field-of-experience.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseYearsRequirement } from '../jd-years.mjs';

const display = (text) => parseYearsRequirement(text).display;

test('a field that starts with "data", "operations" or "growth" is read', () => {
  for (const [text, expected] of [
    ['5+ years of data engineering experience', '5+'],
    ['5+ years of data science experience', '5+'],
    ['5+ years of operations management experience', '5+'],
    ['5+ years of growth marketing experience', '5+'],
    ['8+ years of data center or hyperscale project experience', '8+'],
    ['5+ years of data-driven marketing experience', '5+'],
    ['5+ years of data experience', '5+'],
    ['5+ years of data analysis and reporting experience', '5+'],
    ['5+ years of education technology experience', '5+'],
    ['5+ years of service delivery experience', '5+'],
    ['5+ years of college admissions experience', '5+'],
    ['5+ years of software engineering experience', '5+'],
  ]) {
    assert.equal(display(text), expected, text);
  }
});

test('years that are not the candidate\'s experience stay unread', () => {
  for (const text of [
    'Sabbatical after 5 years of service',
    'Must be 18 years of age or older',
    'We have 10 years of data on customer experience',
    'You will analyze 10 years of data to improve the user experience',
    'Trained on 10 years of data. Experience with SQL is a plus',
    'Enjoy 5 years of growth with an experience budget',
    '10 years of operations customer experience surveys',
    '4 years of college',
    'We share 10 years of growth and experience',
    '10 years of growth and experience',
    'a decade of data experience',
  ]) {
    assert.equal(display(text), 'none stated', text);
  }
});
