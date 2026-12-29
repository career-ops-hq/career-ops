import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAtsText, parseCvMarkdown } from '../scripts/export-ats-text.mjs';

test('the ATS export keeps each role, period and its bullets under the same employer', () => {
  const cv = parseCvMarkdown([
    '## Experience',
    '### Acme -- Remote',
    '**Senior Engineer**',
    '04/2026 – Present',
    '- Led a team of 4 engineers.',
    '',
    '**Engineer**',
    '',
    '04/2025 – 04/2026',
    '**Highlights**',
    '- Built the onboarding tool.',
  ].join('\n'));

  assert.equal(formatAtsText(cv, { section: 'experience' }), [
    '--- EXPERIENCE ---',
    'Senior Engineer at Acme, Remote (04/2026 - Present)',
    '- Led a team of 4 engineers.',
    '',
    'Engineer at Acme, Remote (04/2025 - 04/2026)',
    '- Built the onboarding tool.',
  ].join('\n'));
});

test('a year-leading Pandoc role keeps its bold dates and escaped punctuation', () => {
  const cv = parseCvMarkdown([
    '## **[Professional Experience]{.smallcaps}**',
    '### **Acme** --- Remote',
    '**Staff Engineer**\\',
    '**2025 -- Present**',
    '**2024 Graduate Engineer (Node.js \\_\\_dirname)** \\',
    '**2024 -- 2025**',
    '- Documented --help.',
  ].join('\n'));

  assert.deepEqual(cv.experience, [
    { company: 'Acme', location: 'Remote', role: 'Staff Engineer', duration: '2025 -- Present', bullets: [] },
    { company: 'Acme', location: 'Remote', role: '2024 Graduate Engineer (Node.js __dirname)', duration: '2024 -- 2025', bullets: ['Documented --help.'] },
  ]);
});

test('a year-leading sentence after a bold subheading stays with the current role', () => {
  const cv = parseCvMarkdown([
    '## Experience',
    '### Acme',
    '**Engineer**',
    '2020 - 2024',
    '**Highlights**',
    '2023 was a record year.',
    '- Shipped the tool.',
  ].join('\n'));

  assert.equal(formatAtsText(cv, { section: 'experience' }),
    '--- EXPERIENCE ---\nEngineer at Acme (2020 - 2024)\n- Shipped the tool.');
});

test('bullets and a bold subheading before the first period do not split one role', () => {
  const cv = parseCvMarkdown([
    '## Experience',
    '### Acme',
    '**Engineer**',
    '- Shipped the tool.',
    '**2024 Graduate Program**',
    'Jan 2024 - Present',
  ].join('\n'));

  assert.equal(formatAtsText(cv, { section: 'experience' }),
    '--- EXPERIENCE ---\nEngineer at Acme (Jan 2024 - Present)\n- Shipped the tool.');
});

test('dated highlights stay with their role while a later job can have a single-year period', () => {
  for (const heading of ['Highlights', 'HIGHLIGHTS:', 'Achievements', 'Responsibilities']) {
    const cv = parseCvMarkdown([
      '## Experience',
      '### Acme',
      '**Engineer**',
      '2020 - 2024',
      `**${heading}**`,
      '2023',
      '- Shipped the tool.',
      '**Video Highlights Editor**',
      '2019',
      '- Edited match footage.',
    ].join('\n'));

    assert.equal(formatAtsText(cv, { section: 'experience' }), [
      '--- EXPERIENCE ---',
      'Engineer at Acme (2020 - 2024)',
      '- Shipped the tool.',
      '',
      'Video Highlights Editor at Acme (2019)',
      '- Edited match footage.',
    ].join('\n'), heading);
  }
});

test('a later position with year-first numeric dates matches a separate company entry', () => {
  const company = '### Acme';
  const first = '## Experience\n' + company + '\n**Lead**\n2023 - Present\n- Led the team.\n';
  for (const period of ['2021-09 – 2022-12', '2021/09 - 2022/12', '2021-09-01 to 2022-12-31']) {
    const second = '\n**Engineer**\n' + period + '\n- Built the prototype.';
    const { experience } = parseCvMarkdown(first + second);
    assert.equal(experience.length, 2, period);
    assert.deepEqual(experience, parseCvMarkdown(first + company + second).experience);
  }
});
