import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCvMarkdown } from '../scripts/export-ats-text.mjs';

// A cv.md heading that ends in a colon names the same section as the heading
// without it, as generate-pdf, add-entry and isExperienceHeading already read it.
const germanCv = (suffix) => `# Max Mustermann
max@example.com

## Profil${suffix}

Engineer.

## Ausbildung${suffix}

- BSc Informatik, TU Berlin (2015)

## Kenntnisse${suffix}

- Go
- Rust
`;

const sections = ({ summary, education, skills }) => ({ summary, education, skills });

test('ATS export reads localized headings ending in an ASCII or full-width colon', () => {
  const expected = sections(parseCvMarkdown(germanCv('')));
  assert.equal(expected.summary, 'Engineer.');
  assert.equal(expected.education.length, 1);
  assert.deepEqual(expected.skills, ['Go', 'Rust']);

  for (const suffix of [':', ' :', '\uFF1A']) {
    assert.deepEqual(sections(parseCvMarkdown(germanCv(suffix))), expected, `heading suffix ${JSON.stringify(suffix)}`);
  }
});

test('ATS export reads a trailing colon next to emphasis, Pandoc attributes or after 技能', () => {
  for (const heading of ['**Kenntnisse:**', '*Kenntnisse*:', 'Kenntnisse: {#skills}', '技能：']) {
    const cv = `# Max Mustermann\n\n## ${heading}\n\n- Go\n- Rust\n`;
    assert.deepEqual(parseCvMarkdown(cv).skills, ['Go', 'Rust'], heading);
  }
});

test('ATS export keeps a colon in the middle of a heading', () => {
  const cv = '# Max Mustermann\n\n## Kenntnisse: Sprachen\n\n- Go\n';
  assert.deepEqual(parseCvMarkdown(cv).skills, []);
});
