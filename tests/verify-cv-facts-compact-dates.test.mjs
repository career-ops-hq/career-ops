import assert from 'node:assert/strict';
import { test } from 'node:test';
import { structuredAssociationClaims } from '../verify-cv-facts.mjs';

function check(sourceDates, dates) {
  const source = `## Experience
### Acme
**Engineer**
${sourceDates}
`;
  const job = `<div class="job"><span class="job-company">Acme</span>
    <span class="job-role">Engineer</span><span class="job-period">${dates}</span></div>`;
  return structuredAssociationClaims(job, [source]);
}

test('compact month ranges match the same dates in spaced and ISO notation', () => {
  for (const dates of ['01/2021-10/2023', '01/2021 - 10/2023', '2021-01 - 2023-10', '01.2021-10.2023']) {
    assert.deepEqual(check('01/2021-10/2023', dates), { blocked: [], advisory: [], warnings: [] }, dates);
  }
});

test('changing either month in a compact range still blocks', () => {
  for (const dates of ['02/2021-10/2023', '01/2021-09/2023', '01/2021-11/2023']) {
    const result = check('01/2021-10/2023', dates);
    assert.deepEqual(result.blocked.map(claim => claim.kind), ['employment-dates'], dates);
  }
});

test('year-only evidence cannot verify months in a compact range', () => {
  const result = check('2021 – 2023', '01/2021-10/2023');
  assert.deepEqual(result.blocked, []);
  assert.match(result.warnings.join(' '), /date precision/);
});
