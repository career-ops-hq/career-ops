// tests/cv-markdown-italic-dates.test.mjs — toPlainText() drops an italic
// wrapper around a whole value, so a cv.md dates line written as
// `*September 2024 - Present*` pairs with a payload's plain dates.
//
// Before the fix only `**`/`__` were removed: cv-title-check.mjs kept the
// asterisks in the cv.md dates, no {company, dates} key ever matched, and every
// entry came back unmatched.
//
// Run:  node --test tests/cv-markdown-italic-dates.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPlainText } from '../lib/cv-markdown.mjs';
import { parseCvExperience, checkTitles } from '../cv-title-check.mjs';

test('a value italic from end to end loses its wrapper', () => {
  assert.equal(toPlainText('*September 2024 - Present*'), 'September 2024 - Present');
  assert.equal(toPlainText('_2020 - 2024_'), '2020 - 2024');
  assert.equal(toPlainText('***2020 - 2024***'), '2020 - 2024');
  assert.equal(toPlainText('  *2020*  '), '2020');
});

test('text that is not one italic span is left alone', () => {
  assert.equal(toPlainText('*A* and *B*'), '*A* and *B*');
  assert.equal(toPlainText('* not emphasis *'), '* not emphasis *');
  assert.equal(toPlainText('\\*literal\\*'), '*literal*');
  assert.equal(toPlainText('snake_case_name'), 'snake_case_name');
  assert.equal(toPlainText('2020 - 2024'), '2020 - 2024');
});

test('cv-title-check pairs an italic cv.md dates line with plain payload dates', () => {
  const cvText = [
    '## Experience',
    '',
    '### Acme — Remote',
    '**Senior Engineer**',
    '*September 2024 - Present*',
    '',
  ].join('\n');
  const cv = parseCvExperience(cvText);
  assert.deepEqual(cv, [{ company: 'Acme', title: 'Senior Engineer', dates: 'September 2024 - Present' }]);

  const result = checkTitles(cv, [{ company: 'Acme', title: 'Senior Engineer', dates: 'September 2024 - Present' }]);
  assert.equal(result.matched.length, 1);
  assert.equal(result.unmatchedTailored.length, 0);
});
