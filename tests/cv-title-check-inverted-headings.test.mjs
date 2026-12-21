// tests/cv-title-check-inverted-headings.test.mjs — a cv.md whose experience
// headings read `### {Job Title} — {Employer}` and whose bold line carries the
// dates (`**Lyon | January 2021 – December 2025**`) must parse, and pair with
// the tailored payload, the same way the canonical `### Company — Location`
// shape does (#9637).
//
// parseCvExperience took the first half of the heading as the company by
// position, so the job title became the "company", the bold dates line became
// the "title" and the first bullet became the "dates". Every field was wrong
// and no entry could pair, so the check compared 0 entries. A trailing italic
// note after the bold dates (`**…** *(contract signed in October 2020)*`)
// dropped the entry completely before it got that far.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { parseCvExperience, parseTailoredExperience, checkTitles, diagnoseUnverified } = await import(
  pathToFileURL(join(ROOT, 'cv-title-check.mjs')).href
);
const { boldLineText } = await import(pathToFileURL(join(ROOT, 'lib/cv-markdown.mjs')).href);

const CV = [
  '# CV -- Jane Doe', '',
  '## Professional Experience', '',
  '### Delivery Manager / CTO — Acme Agency',
  '**Lyon | January 2021 – December 2025** *(contract signed in October 2020)*', '',
  '- Led delivery for a 25-person agency.', '',
  '### Chief Digital Officer — Beta Engineering',
  '**Lyon | September 2019 – June 2020**', '',
  '- Owned the digital roadmap.', '',
  '### Programme Director — Gamma Applications',
  '**Lyon | December 2016 – January 2019**', '',
  '- Ran complex IT programmes.', '',
].join('\n');

test('an inverted ### Title — Employer heading reads title, employer and dates from the right halves', () => {
  assert.deepEqual(parseCvExperience(CV), [
    { company: 'Acme Agency', title: 'Delivery Manager / CTO', dates: 'January 2021 – December 2025' },
    { company: 'Beta Engineering', title: 'Chief Digital Officer', dates: 'September 2019 – June 2020' },
    { company: 'Gamma Applications', title: 'Programme Director', dates: 'December 2016 – January 2019' },
  ]);
});

test('an italic note after the bold dates line does not drop the entry', () => {
  const cv = [
    '## Experience', '',
    '### Head of Data — Delta Systems',
    '**Paris | March 2015 – May 2018** *(internal transfer)*', '',
    '- Built the data team.', '',
  ].join('\n');
  assert.deepEqual(parseCvExperience(cv), [
    { company: 'Delta Systems', title: 'Head of Data', dates: 'March 2015 – May 2018' },
  ]);
});

test('boldLineText keeps the bold block and drops a trailing italic qualifier', () => {
  assert.equal(
    boldLineText('**Lyon | January 2021 – December 2025** *(contract signed in October 2020)*'),
    'Lyon | January 2021 – December 2025',
  );
  assert.equal(boldLineText('**Engineer** *note*'), 'Engineer');
  // Plain text after the bold block is still not a title line.
  assert.equal(boldLineText('**Engineer** · 2020'), null);
});

test('an inverted cv.md entry pairs with its payload entry and catches a drifted title', () => {
  const payload = {
    experience: [
      { company: 'Acme Agency', role: 'Chief Information Officer', dates: 'January 2021 – December 2025' },
      { company: 'Beta Engineering', role: 'Chief Digital Officer', dates: 'September 2019 – June 2020' },
    ],
  };
  const cvEntries = parseCvExperience(CV);
  const tailored = parseTailoredExperience(payload);
  const result = checkTitles(cvEntries, tailored);
  assert.equal(result.matched.length, 1, 'the unchanged Beta title matches');
  assert.equal(result.mismatches.length, 1, 'the drifted Acme title is caught');
  assert.equal(result.mismatches[0].cvTitle, 'Delivery Manager / CTO');
  assert.equal(result.mismatches[0].tailoredTitle, 'Chief Information Officer');
  assert.equal(diagnoseUnverified(cvEntries, tailored, result), null, 'the run compared entries');
});

test('a canonical heading keeps its company-first reading', () => {
  const cv = [
    '## Experience', '',
    '### Acme Corp -- Remote', '',
    '**Senior Software Engineer**', '2020 – 2024', '',
    '- Did things', '',
  ].join('\n');
  assert.deepEqual(parseCvExperience(cv), [
    { company: 'Acme Corp', title: 'Senior Software Engineer', dates: '2020 – 2024' },
  ]);
});

// CodeRabbit review threads on the same parser (santifer, 21 Dec 14:15 UTC).
test('an inverted entry ending at EOF or the next heading parses', () => {
  // The entry's dates are in the bold line, so there is nothing to read on the
  // line after it: at EOF, or at the next heading, `dates` stayed null and the
  // entry was dropped. A bullet under it was never its dates either.
  assert.deepEqual(parseCvExperience([
    '## Experience', '',
    '### Engineer — Acme', '**2021 – 2025**',
  ].join('\n')), [
    { company: 'Acme', title: 'Engineer', dates: '2021 – 2025' },
  ]);
  assert.deepEqual(parseCvExperience([
    '## Experience', '',
    '### Engineer — Acme', '**2021 – 2025**', '',
    '### Analyst — Beta', '**2019 – 2021**', '',
  ].join('\n')), [
    { company: 'Acme', title: 'Engineer', dates: '2021 – 2025' },
    { company: 'Beta', title: 'Analyst', dates: '2019 – 2021' },
  ]);
});

test('a bold line whose two halves both carry dates skips the entry', () => {
  // datesInBoldLine() cannot say which half is the dates. Falling through to
  // the canonical push named the job title as the company and the bullet as
  // the dates; the entry is skipped instead.
  const cv = [
    '## Experience', '',
    '### Engineer — Acme', '**Paris 2020 | 2021 – 2025** *note*', '',
    '- Built systems', '',
  ].join('\n');
  assert.deepEqual(parseCvExperience(cv), []);
});

test('two year tokens in a canonical title are not a date range', () => {
  // "Windows Server 2019/2022 Engineer" is a title, not a range: the entry
  // keeps its company-first reading when the next line carries the dates.
  const cv = [
    '## Experience', '',
    '### Acme — Remote', '**Windows Server 2019/2022 Engineer**', '2021 – 2025', '',
  ].join('\n');
  assert.deepEqual(parseCvExperience(cv), [
    { company: 'Acme', title: 'Windows Server 2019/2022 Engineer', dates: '2021 – 2025' },
  ]);
  // A dash between the years is a range even inside a title, and the date
  // line after it still says this entry is written company-first.
  const dashed = [
    '## Experience', '',
    '### Acme — Remote', '**Windows Server 2016-2019 Administrator**', '2021 – 2025', '',
  ].join('\n');
  assert.deepEqual(parseCvExperience(dashed), [
    { company: 'Acme', title: 'Windows Server 2016-2019 Administrator', dates: '2021 – 2025' },
  ]);
});

test('a French present phrase marks the bold line as a date range', () => {
  // "aujourd'hui" splits on the apostrophe and "à ce jour" on its spaces, so
  // neither reached PRESENT_WORDS; the year count was one and the entry was
  // read company-first, the title stored as the company.
  for (const phrase of ["2021 – aujourd'hui", '2021 – à ce jour']) {
    const cv = [
      '## Experience', '',
      '### Ingénieur — Acme', `**${phrase}**`, '',
      '- Built things', '',
    ].join('\n');
    assert.deepEqual(parseCvExperience(cv), [
      { company: 'Acme', title: 'Ingénieur', dates: phrase },
    ], phrase);
  }
});
