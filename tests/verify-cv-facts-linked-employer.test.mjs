// tests/verify-cv-facts-linked-employer.test.mjs — an employer heading written
// as a link (`### [Acme](https://acme.example) — Remote`) is still checked.
//
// sourceExperience() read the employer with headingText(), which keeps link
// markup, so the employer was "[Acme](https://acme.example)". No tailored-CV
// company matched it, and every date and title association for that employer
// went unchecked: invented employment dates passed with only an "unmatched
// employer" warning, though the same dates block under a plain heading.
// parseCompanyHeading() already read a linked heading as its link text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { headingText, headingTextWithoutLinks, parseCompanyHeading } from '../lib/cv-markdown.mjs';
import { structuredAssociationClaims } from '../verify-cv-facts.mjs';

// The title check flags a title the source records at another employer.
const cv = (heading) => `## Experience
${heading}
**Senior Engineer**
2021 – 2024
- Built the billing service.

### Globex — Remote
**Principal Engineer**
2017 – 2021
- Led the platform team.
`;

function job(role, dates) {
  return `<div class="job"><span class="job-company">Acme</span>
    <span class="job-role">${role}</span><span class="job-period">${dates}</span>
    <ul><li>Built the billing service.</li></ul></div>`;
}

const HEADINGS = [
  // Control: a plain heading was always checked.
  '### Acme — Remote',
  '### [Acme](https://acme.example) — Remote',
  '### [Acme](https://acme.example "Acme Inc.") – Berlin',
  '### [Acme](https://acme.example)',
];

test('invented employment dates under a linked employer are blocked, as under a plain one', () => {
  for (const heading of HEADINGS) {
    const result = structuredAssociationClaims(job('Senior Engineer', '2016 – 2020'), [cv(heading)]);
    assert.deepEqual(result.blocked.map((claim) => claim.kind), ['employment-dates'], heading);
    assert.deepEqual(result.warnings, [], heading);
  }
});

test('a title moved from another employer to a linked one is flagged, as to a plain one', () => {
  for (const heading of HEADINGS) {
    const result = structuredAssociationClaims(job('Principal Engineer', '2021 – 2024'), [cv(heading)]);
    assert.deepEqual(result.advisory.map((claim) => claim.kind), ['title-association'], heading);
    assert.deepEqual(result.warnings, [], heading);
  }
});

test('the recorded title and dates under a linked employer pass with no warning', () => {
  for (const heading of HEADINGS) {
    assert.deepEqual(
      structuredAssociationClaims(job('Senior Engineer', '2021 – 2024'), [cv(heading)]),
      { blocked: [], advisory: [], warnings: [] },
      heading,
    );
  }
});

test('the shared reader reads a link as its text, and leaves everything else to headingText', () => {
  assert.equal(headingTextWithoutLinks('### [Acme](https://acme.example) — Remote', 3), 'Acme — Remote');
  assert.equal(headingTextWithoutLinks('### **[Acme](https://acme.example)** — Remote', 3), 'Acme — Remote');
  // An escaped bracket is not a link, so the text stays as written.
  assert.equal(headingTextWithoutLinks('### \\[Acme\\](https://acme.example) — Remote', 3), '[Acme](https://acme.example) — Remote');
  assert.equal(headingTextWithoutLinks('## [Experience](#experience)', 3), null);
  assert.equal(headingTextWithoutLinks('[Acme](https://acme.example)', 3), null);
  for (const heading of ['### Acme — Remote', '### Acme \\| Labs — Remote {#acme}', '### Acme #']) {
    assert.equal(headingTextWithoutLinks(heading, 3), headingText(heading, 3), heading);
  }
  assert.deepEqual(parseCompanyHeading('### [Acme](https://acme.example) — Remote'), { company: 'Acme', location: 'Remote' });
});
