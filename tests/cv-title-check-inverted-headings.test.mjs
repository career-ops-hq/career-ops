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
