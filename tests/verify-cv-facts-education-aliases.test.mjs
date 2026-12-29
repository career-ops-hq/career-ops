// tests/verify-cv-facts-education-aliases.test.mjs — degree and school records
// are read under every title the section table maps to Education.
//
// sourceEducation() read records only under a heading that was exactly
// "Education". Under `## Educación`, `## Ausbildung` or `## Education &
// Certifications`, which lib/cv-section-aliases.mjs maps to education, it
// found no records. A tailored CV that paired a degree with the wrong school
// then got only a warning, and a faithful one got the same warning, which
// --strict-fact-check turns into a failure.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { structuredAssociationClaims } from '../verify-cv-facts.mjs';

// The flat `Degree, School (Year)` lines of examples/cv-example.md.
const cv = (heading) => `# Alex Doe

## ${heading}

- MS Computer Science, UT Austin (2018)
- BS Computer Science, UC Berkeley (2016)
`;

function eduItem(degree, school, year) {
  return `<div class="edu-item"><div class="edu-title">${degree} <span class="edu-org">${school}</span></div>
    <span class="edu-year">${year}</span></div>`;
}

const HEADINGS = [
  // Control: an exact "Education" title was always read.
  'Education',
  'Educación',
  'Ausbildung',
  'Education & Certifications',
];

for (const heading of HEADINGS) {
  test(`a degree paired with the wrong school is blocked under "${heading}"`, () => {
    const result = structuredAssociationClaims(eduItem('MS Computer Science', 'UC Berkeley', '2018'), [cv(heading)]);
    assert.deepEqual(result.blocked.map((claim) => claim.kind), ['education-association']);
    assert.deepEqual(result.warnings, []);
  });

  test(`the recorded degree and school pass with no warning under "${heading}"`, () => {
    assert.deepEqual(
      structuredAssociationClaims(eduItem('MS Computer Science', 'UT Austin', '2018'), [cv(heading)]),
      { blocked: [], advisory: [], warnings: [] },
    );
  });
}

test('a section the table maps to something else is still not read as Education', () => {
  const result = structuredAssociationClaims(eduItem('MS Computer Science', 'UC Berkeley', '2018'), [cv('Certifications')]);
  assert.deepEqual(result.blocked, []);
  assert.ok(result.warnings.some((warning) => warning.includes('Education')), JSON.stringify(result.warnings));
});
