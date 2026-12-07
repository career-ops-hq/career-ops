import assert from 'node:assert/strict';
import { test } from 'node:test';
import { structuredAssociationClaims } from '../verify-cv-facts.mjs';

const source = `## Experience
### Acme
**Senior Engineer**
04/2026 – Present
- Led a team of 4 engineers.

**Engineer**
04/2025 – 04/2026
**Highlights**
- Built the onboarding tool.
`;

function job(role, dates, bullet = '') {
  return `<div class="job"><span class="job-company">Acme</span>
    <span class="job-role">${role}</span><span class="job-period">${dates}</span>
    <ul><li>${bullet}</li></ul></div>`;
}

test('both roles under one employer support their recorded employment dates', () => {
  const html = job('Senior Engineer', '04/2026 – Present') + job('Engineer', '04/2025 – 04/2026');
  assert.deepEqual(structuredAssociationClaims(html, [source]), { blocked: [], advisory: [], warnings: [] });
});

test('a bold highlights heading does not turn invented dates into an unverified gap', () => {
  const result = structuredAssociationClaims(job('Engineer', '01/2020 – 04/2026'), [source]);
  assert.deepEqual(result.blocked.map(claim => claim.kind), ['employment-dates']);
});

test('moving a metric between roles at the same employer raises a context warning', () => {
  const html = job('Engineer', '04/2025 – 04/2026', 'Led a team of 4 engineers.');
  const result = structuredAssociationClaims(html, [source]);
  assert.ok(result.advisory.some(claim => claim.kind === 'metric-context'));
});
