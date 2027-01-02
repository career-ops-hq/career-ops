// sourceEducation() matched the cv.md Education heading whole, so
// "## Education:" read no degree-school records and a swapped pair in the
// tailored CV passed with only a coverage warning instead of blocking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyFacts } from '../verify-cv-facts.mjs';

const eduItem = (title, org, year) =>
  `<div class="edu-item"><div class="edu-title">${title} <span class="edu-org">${org}</span></div><span class="edu-year">${year}</span></div>`;

function run(heading, html) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-edu-colon-'));
  try {
    writeFileSync(join(dir, 'cv.md'), [
      '# Jane Doe', '',
      heading, '',
      '- BSc Computer Science, Stanford University (2018)',
      '- MSc Physics, MIT (2020)', '',
    ].join('\n'));
    return verifyFacts(html, { sourcePaths: ['cv.md'], cwd: dir, configPath: join(dir, 'missing.json') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const heading of ['## Education', '## Education:', '## Education :', '## Education：', '## Formación:']) {
  test(`${heading} blocks a swapped degree-school pair`, () => {
    const result = run(heading, eduItem('MSc Physics', 'Stanford University', '2018'));
    assert.equal(result.verdict, 'block', JSON.stringify(result));
    assert.deepEqual(result.unsupportedFacts.map(f => f.kind), ['education-association']);
  });

  test(`${heading} blocks a graduation year the source contradicts`, () => {
    const result = run(heading, eduItem('BSc Computer Science', 'Stanford University', '2015'));
    assert.equal(result.verdict, 'block', JSON.stringify(result));
    assert.deepEqual(result.unsupportedFacts.map(f => f.kind), ['graduation-date']);
  });

  test(`${heading} passes a matching degree, school and year`, () => {
    const result = run(heading, eduItem('BSc Computer Science', 'Stanford University', '2018'));
    assert.equal(result.verdict, 'pass', JSON.stringify(result));
    assert.equal(result.coverage, null);
  });
}

test('a colon does not turn another heading into Education', () => {
  const result = run('## Projects:', eduItem('MSc Physics', 'Stanford University', '2018'));
  assert.notEqual(result.verdict, 'block', JSON.stringify(result));
});
