// tests/add-entry-role-dedup.test.mjs — `add` recognizes a role by its
// company and title, not by the whole `### Company — Location` heading.
//
// cvHasEntry() compared the dedupKey with each `###` heading and bold span
// whole. A dedupKey of "Globex" never equalled `Globex — Remote`, so re-adding
// a role already in cv.md appended it a second time. Keying by the title
// instead matched any employer's role with that title, so a new role at
// another company was dropped as a "duplicate".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAdd, cvHasEntry } from '../add-entry.mjs';

const CV = `# Jane Doe

## Work Experience

### Globex — Remote
**Senior Engineer**
2020 - 2022
- Built the billing pipeline

### [Initech](https://initech.example) — Austin, TX
**Staff Engineer**
2018 - 2020
- Led the platform team

## Skills

- Python
`;

const role = (dedupKey, entry) => ({ cv: { section: 'Work Experience', dedupKey, entry } });

test('re-adding a role keyed by its company is a duplicate', () => {
  const entry = '### Globex — Remote\n**Senior Engineer**\n2020 - 2022\n- Built the billing pipeline';
  const out = applyAdd(role('Globex', entry), { cvText: CV });
  assert.equal(out.result.cv.status, 'duplicate');
  assert.equal(out.cv, CV);
});

test('the company and title match case-insensitively, and a linked company by its text', () => {
  assert.equal(cvHasEntry(CV, 'Work Experience', 'globex', '### GLOBEX — Remote\n**senior engineer**'), true);
  assert.equal(cvHasEntry(CV, 'Work Experience', 'Initech', '### Initech — Austin, TX\n**Staff Engineer**'), true);
});

test('the same title at a different employer is added', () => {
  const entry = '### Hooli — Palo Alto, CA\n**Senior Engineer**\n2022 - Present\n- Ran search infra';
  const out = applyAdd(role('Senior Engineer', entry), { cvText: CV });
  assert.equal(out.result.cv.status, 'added');
  assert.match(out.cv, /### Hooli — Palo Alto, CA/);
});

test('a new title at the same employer is added', () => {
  const entry = '### Globex — Remote\n**Principal Engineer**\n2022 - Present\n- Set the architecture';
  const out = applyAdd(role('Globex', entry), { cvText: CV });
  assert.equal(out.result.cv.status, 'added');
  assert.match(out.cv, /\*\*Principal Engineer\*\*/);
});

test('a title followed by dates on the same line is read', () => {
  const cv = CV.replace('**Senior Engineer**\n2020 - 2022', '**Senior Engineer** · 2020 - 2022');
  assert.equal(cvHasEntry(cv, 'Work Experience', 'Globex', '### Globex — Remote\n**Senior Engineer** · 2020 - 2022'), true);
});

test('a project entry still dedups by its bold name', () => {
  const cv = `${CV}\n## Projects\n\n- **FraudShield** (Open Source) -- fraud detection\n`;
  assert.equal(cvHasEntry(cv, 'Projects', 'FraudShield', '- **FraudShield** (Open Source)'), true);
  assert.equal(cvHasEntry(cv, 'Projects', 'Mailer', '- **Mailer** (Open Source)'), false);
});
