// tests/verify-cv-facts-company-hyphen.test.mjs — the fact verifier reads a
// hyphenated employer name the way parseCompanyHeading() does.
//
// sourceExperience() split the heading at the first spaced dash or hyphen,
// so a generated CV with employer `Acme - Health` was recorded as `Acme`
// and the employer read as unmatched; the employment-dates check was skipped.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { structuredAssociationClaims } from '../verify-cv-facts.mjs';

const source = `## Experience
### Acme - Health — Remote
**Senior Engineer**
2021 – 2024
- Built the billing service.

### Globex — Remote
**Principal Engineer**
2017 – 2021
- Led the platform team.
`;

function job(role, dates) {
  return `<div class="job"><span class="job-company">Acme - Health</span>
    <span class="job-role">${role}</span><span class="job-period">${dates}</span>
    <ul><li>Built the billing service.</li></ul></div>`;
}

test('invented employment dates under a hyphenated employer name are blocked', () => {
  const result = structuredAssociationClaims(job('Senior Engineer', '2016 – 2020'), [source]);
  assert.deepEqual(result.blocked.map((claim) => claim.kind), ['employment-dates']);
  assert.deepEqual(result.warnings, []);
});

test('the recorded title and dates under a hyphenated employer name pass with no warning', () => {
  assert.deepEqual(
    structuredAssociationClaims(job('Senior Engineer', '2021 – 2024'), [source]),
    { blocked: [], advisory: [], warnings: [] },
  );
});

// A company written with a compact middle dot ("Acme·Labs") must reach the
// verifier with the same spacing as the heading, or the exact employer match
// misses and the employment-dates check is skipped.
const compactSource = `## Experience
### Acme·Labs — Remote
**Staff Engineer**
2019 – 2022
- Ran the data platform.
`;

function compactJob(role, dates) {
  return `<div class="job"><span class="job-company">Acme·Labs</span>
    <span class="job-role">${role}</span><span class="job-period">${dates}</span>
    <ul><li>Ran the data platform.</li></ul></div>`;
}

test('invented employment dates under a compact middle-dot employer name are blocked', () => {
  const result = structuredAssociationClaims(compactJob('Staff Engineer', '2016 – 2018'), [compactSource]);
  assert.deepEqual(result.blocked.map((claim) => claim.kind), ['employment-dates']);
  assert.deepEqual(result.warnings, []);
});

test('the recorded title and dates under a compact middle-dot employer name pass with no warning', () => {
  assert.deepEqual(
    structuredAssociationClaims(compactJob('Staff Engineer', '2019 – 2022'), [compactSource]),
    { blocked: [], advisory: [], warnings: [] },
  );
});
