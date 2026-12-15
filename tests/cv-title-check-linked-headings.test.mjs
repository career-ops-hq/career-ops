// tests/cv-title-check-linked-headings.test.mjs — a cv.md whose experience
// headings link the company (`### [Acme Corp](https://acme.example) — Remote`)
// must still pair with a tailored payload that names the plain company.
//
// parseCvExperience took the company straight from the heading, so the raw
// `[Acme Corp](https://…)` markup became the company name. It never matched a
// payload's "Acme Corp", every entry went unpaired, and the check reported
// nothing for a CV whose titles were in fact unchanged (or changed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { parseCvExperience, parseTailoredExperience, checkTitles } = await import(
  pathToFileURL(join(ROOT, 'cv-title-check.mjs')).href
);

const CV = [
  '# CV -- Jane Doe', '',
  '## Experience', '',
  '### [Acme Corp](https://acme.example/about) — New York, NY', '',
  '**Senior Software Engineer**', '', '2020 – 2024', '',
  '- Did things', '',
  '### [*Beta Labs*](https://beta.example "Beta home") -- Remote', '',
  '**Engineer**', '', '2018 – 2020', '',
  '### Gamma Inc -- Remote', '',
  '**Analyst**', '', '2016 – 2018', '',
].join('\n');

test('linked company headings yield the link text as the company', () => {
  const entries = parseCvExperience(CV);
  assert.deepEqual(entries.map((e) => e.company), ['Acme Corp', 'Beta Labs', 'Gamma Inc']);
});

test('a linked heading pairs with the plain payload company', () => {
  const payload = {
    experience: [
      { company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2020 – 2024' },
      { company: 'Beta Labs', role: 'Principal Engineer', dates: '2018 – 2020' },
    ],
  };
  const result = checkTitles(parseCvExperience(CV), parseTailoredExperience(payload));
  assert.equal(result.matched.length, 1, 'unchanged Acme title is matched');
  assert.equal(result.mismatches.length, 1, 'drifted Beta title is caught');
  assert.equal(result.mismatches[0].cvTitle, 'Engineer');
  assert.equal(result.mismatches[0].tailoredTitle, 'Principal Engineer');
  assert.equal(result.unmatchedTailored.length, 0, 'no payload entry left unpaired');
});

test('brackets that are not a link stay as written', () => {
  const cv = ['## Experience', '', '### Acme [EMEA] -- London', '', '**Engineer**', '', '2020 – 2022', ''].join('\n');
  assert.equal(parseCvExperience(cv)[0]?.company, 'Acme [EMEA]');
});
