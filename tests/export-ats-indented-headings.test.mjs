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
  '- Led the payments migration.',
  '',
  '  ### Beta Corp — Bengaluru',
  '**Staff Engineer**',
  '2017 - 2020',
  '- Designed the search index.',
  '',
  ' ## Projects',
  '',
  '  ### DevSensei',
  '- Answered repo questions.',
  '- Added the changelog bot.',
  '',
  '   ### CourtBlock',
  '- Tracked court hearing dates.',
  '',
].join('\n');

function pickExperience(entry) {
  return {
    company: entry.company,
    location: entry.location,
    role: entry.role,
    duration: entry.duration,
    bullets: entry.bullets,
  };
}

test('experience and project headings indented up to three spaces are read', () => {
  const parsed = parseCvMarkdown(CV);
  assert.equal(parsed.experience.length, 2);
  assert.deepEqual(pickExperience(parsed.experience[0]), {
    company: 'Acme',
    location: 'Remote',
    role: 'Senior Engineer',
    duration: '2020 - Present',
    bullets: ['Built the billing platform.', 'Led the payments migration.'],
  });
  assert.deepEqual(pickExperience(parsed.experience[1]), {
    company: 'Beta Corp',
    location: 'Bengaluru',
    role: 'Staff Engineer',
    duration: '2017 - 2020',
    bullets: ['Designed the search index.'],
  });
  assert.deepEqual(parsed.projects, [
    { name: 'DevSensei', bullets: ['Answered repo questions.', 'Added the changelog bot.'] },
    { name: 'CourtBlock', bullets: ['Tracked court hearing dates.'] },
  ]);
  const formatted = formatAtsText(parsed, { section: 'experience' });
  assert.match(formatted, /Senior Engineer at Acme, Remote \(2020 - Present\)/);
  assert.match(formatted, /Staff Engineer at Beta Corp, Bengaluru \(2017 - 2020\)/);
});

test('four spaces or a tab still read as code, not headings', () => {
  const parsed = parseCvMarkdown('# Jane\n\n    ## Experience\n    ### Acme — Remote\n');
  assert.deepEqual(parsed.experience, []);
  assert.deepEqual(parsed.projects, []);
});

test('four-space or tab indented H3 under a recognized H2 stays out of experience and projects', () => {
  const parsed = parseCvMarkdown([
    '# Jane',
    '',
    '## Experience',
    '',
    '    ### Acme — Remote',
    '**Senior Engineer**',
    '- Built the billing platform.',
    '',
    '\t### Beta Corp — Bengaluru',
    '',
    '  ## Projects',
    '',
    '\t### DevSensei',
    '    ### CourtBlock',
    '',
  ].join('\n'));
  assert.deepEqual(parsed.experience, []);
  assert.deepEqual(parsed.projects, []);
});
