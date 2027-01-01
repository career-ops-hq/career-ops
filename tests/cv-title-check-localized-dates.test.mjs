// tests/cv-title-check-localized-dates.test.mjs — normalizeDates() gives the
// same key to the same dates written in another language.
//
// A CV tailored into the output language (language.output, or a per-JD
// language rule) translates its dates: cv.md says "September 2024 - Present"
// and the payload says "Setembro 2024 - Presente". Before the fix the
// {company, dates} key compared those strings as written, so no entry paired,
// every one came back unmatched, and the title check verified nothing for a
// non-English CV.
//
// Run:  node --test tests/cv-title-check-localized-dates.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDates, parseCvExperience, checkTitles } from '../cv-title-check.mjs';

const same = (a, b) => assert.equal(normalizeDates(a), normalizeDates(b), `${a} vs ${b}`);
const differ = (a, b) => assert.notEqual(normalizeDates(a), normalizeDates(b), `${a} vs ${b}`);

test('translated month names and "present" words give the English key', () => {
  same('September 2024 - Present', 'Setembro 2024 - Presente');
  same('September 2024 - Present', 'setembro de 2024 – atual');
  same('March 2019 - March 2020', 'Março 2019 - Março 2020');
  same('March 2019 - March 2020', 'marzo del 2019 - marzo del 2020');
  same('July 2019 - March 2023', 'juillet 2019 - mars 2023');
  same('December 2018 - Present', 'Dezember 2018 - heute');
  same('February 2021 - Present', 'febbraio 2021 - oggi');
  same('June 2020 - Present', "juin 2020 - aujourd'hui");
  same('August 2017 - October 2018', 'sierpień 2017 - październik 2018');
});

test('abbreviations pair with full names', () => {
  same('September 2024 - Present', 'Sep 2024 - Present');
  same('September 2024 - Present', 'Sept. 2024 - Present');
  same('October 2018 - December 2019', 'out. 2018 - dez. 2019');
  same('January 2013 - December 2020', 'ene 2013 - dic 2020');
});

test('a trailing duration does not change the key', () => {
  same('April 2023 - Present (3 years 3 months)', 'Abril 2023 - Presente');
  same('April 2023 - Present (3 years 3 months)', 'Abril 2023 - Presente (3 anos e 3 meses)');
  same('May 2020 - September 2020 (5 months)', 'Maio 2020 - Setembro 2020 (5 meses)');
});

test('a parenthesized date range is kept, not stripped as a duration', () => {
  differ('(2019 - 2021)', '(2022 - 2023)');
  differ('(2019 - 2021)', '');
  differ('Acme (2019 - 2021)', 'Acme');
  differ('September 2019 - Present (since 2019)', 'September 2019 - Present');
  same('(2019 - 2021)', '(2019 – 2021)');
  same('January 2013 - December 2020 (8 years)', 'Janeiro 2013 - Dezembro 2020 (8 anos)');
  same('March 2019 - March 2020 (1 year, 1 month)', 'Março 2019 - Março 2020');
});

test('two roles at one company dated only by parenthesized ranges stay apart', () => {
  const cv = [
    { company: 'Acme', title: 'Engineer', dates: '(2019 - 2021)' },
    { company: 'Acme', title: 'Senior Engineer', dates: '(2022 - 2023)' },
  ];
  const result = checkTitles(cv, [
    { company: 'Acme', title: 'Engineer', dates: '(2019 - 2021)' },
    { company: 'Acme', title: 'Staff Engineer', dates: '(2022 - 2023)' },
  ]);
  assert.equal(result.ambiguous.length, 0);
  assert.equal(result.matched.length, 1);
  assert.equal(result.mismatches.length, 1);
  assert.equal(result.mismatches[0].tailoredTitle, 'Staff Engineer');
});

test('different dates still give different keys', () => {
  differ('September 2024 - Present', 'Setembro 2023 - Presente');
  differ('June 2020 - Present', 'July 2020 - Present');
  differ('June 2020 - Present', 'Juli 2020 - Present');
  differ('March 2019 - March 2020', 'March 2019 - Present');
  differ('2020-2024', 'June 2020 - Present');
});

test('"jui" names no month: juin and juillet share it', () => {
  differ('jui 2020 - Present', 'June 2020 - Present');
  differ('jui 2020 - Present', 'July 2020 - Present');
});

test('existing separator normalization still holds', () => {
  same('09/2021 -- Present', '09/2021 - Present');
  same('09/2021 — Present', '09/2021-Present');
});

test('a pt-BR payload pairs with an English cv.md and still catches title drift', () => {
  const cvText = [
    '## Experience',
    '',
    '### Acme -- Remote',
    '**Senior Engineer**',
    '*September 2024 - Present*',
    '',
    '### Initech -- Remote',
    '**Technical Lead**',
    '*July 2019 - March 2023 (3 years 9 months)*',
    '',
  ].join('\n');
  const cv = parseCvExperience(cvText);
  assert.equal(cv.length, 2);

  const result = checkTitles(cv, [
    { company: 'Acme', title: 'Senior Engineer', dates: 'Setembro 2024 - Presente' },
    { company: 'Initech', title: 'Head of Engineering', dates: 'Julho 2019 - Março 2023' },
  ]);
  assert.equal(result.matched.length, 1);
  assert.equal(result.mismatches.length, 1);
  assert.equal(result.mismatches[0].cvTitle, 'Technical Lead');
  assert.equal(result.mismatches[0].tailoredTitle, 'Head of Engineering');
  assert.equal(result.unmatchedTailored.length, 0);
  assert.equal(result.unmatchedCv.length, 0);
});
