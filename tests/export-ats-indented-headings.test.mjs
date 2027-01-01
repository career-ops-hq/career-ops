// tests/export-ats-indented-headings.test.mjs — parseCvMarkdown() in
// scripts/export-ats-text.mjs reads H2/H3 headings that start with up to three
// spaces, the ATX heading shape lib/cv-markdown.mjs already accepts.
//
// `  ## Experience` and `   ### Acme — Remote` are valid CommonMark headings
// (and Pandoc output can carry them), but the exporter's own ^## / ^###
// regexes required column 0, so the whole CV exported empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCvMarkdown, formatAtsText } from '../scripts/export-ats-text.mjs';

const CV = [
  '# Jane Doe',
  '',
  '  ## Experience',
  '',
  '   ### Acme — Remote',
  '**Senior Engineer**',
  '2020 - Present',
  '- Built the billing platform.',
  '',
  ' ## Projects',
  '',
  '  ### DevSensei',
  '- Answered repo questions.',
  '',
].join('\n');

test('experience and project headings indented up to three spaces are read', () => {
  const parsed = parseCvMarkdown(CV);
  assert.equal(parsed.experience.length, 1);
  assert.deepEqual(
    {
      company: parsed.experience[0].company,
      location: parsed.experience[0].location,
      role: parsed.experience[0].role,
      duration: parsed.experience[0].duration,
      bullets: parsed.experience[0].bullets,
    },
    {
      company: 'Acme',
      location: 'Remote',
      role: 'Senior Engineer',
      duration: '2020 - Present',
      bullets: ['Built the billing platform.'],
    },
  );
  assert.deepEqual(parsed.projects, [{ name: 'DevSensei', bullets: ['Answered repo questions.'] }]);
  assert.match(formatAtsText(parsed, { section: 'experience' }), /Senior Engineer at Acme, Remote \(2020 - Present\)/);
});

test('four spaces or a tab still read as code, not headings', () => {
  const parsed = parseCvMarkdown('# Jane\n\n    ## Experience\n    ### Acme — Remote\n');
  assert.deepEqual(parsed.experience, []);
  assert.deepEqual(parsed.projects, []);
});
