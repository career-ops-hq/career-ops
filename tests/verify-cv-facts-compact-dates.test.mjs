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

test('compact ranges match across month padding, separators and ISO notation', () => {
  for (const [source, dates] of [
    ['01/2021-10/2023', '01/2021-10/2023'],
    ['5/2026-7/2026', '5/2026-07/2026'],
    ['9/2019-10/2020', '09/2019 - 10/2020'],
    ['01/2021-10/2023', '2021-01 - 2023-10'],
    ['2026-05/2026-07', '5/2026-7/2026'],
    ['01/2021-10/2023', '01.2021-10.2023'],
  ]) {
    assert.deepEqual(check(source, dates), { blocked: [], advisory: [], warnings: [] }, dates);
  }
});

test('changing either month in a compact range still blocks', () => {
  for (const [source, dates] of [
    ['01/2021-10/2023', '02/2021-10/2023'],
    ['5/2026-07/2026', '5/2026-8/2026'],
    ['01/2021-10/2023', '01/2021-09/2023'],
    ['01/2021-10/2023', '01/2021-11/2023'],
    ['10/2021 - 10/2023', '2021-10/2023-11'],
  ]) {
    const result = check(source, dates);
    assert.deepEqual(result.blocked.map(claim => claim.kind), ['employment-dates'], dates);
  }
});

test('year-only evidence cannot verify months in a compact range', () => {
  const result = check('2021 – 2023', '01/2021-10/2023');
  assert.deepEqual(result.blocked, []);
  assert.match(result.warnings.join(' '), /date precision/);
});
