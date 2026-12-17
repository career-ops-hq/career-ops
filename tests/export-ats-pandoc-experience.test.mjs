import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAtsText, parseCvMarkdown } from '../scripts/export-ats-text.mjs';

test('ordinary and Word/Pandoc CVs export the same experience for an ATS form', () => {
  const plain = [
    '## Professional Experience',
    '### A--B — Remote',
    '**2024 Graduate Engineer, C++**',
    '09/2021 -- Present',
    '- Documented the --help flag.',
  ];
  const pandoc = [
    '## **[Professional Experience]{.smallcaps}**',
    '### **A--B** --- Remote',
    '**2024 Graduate Engineer, C++**\\',
    '**09/2021 -- Present**',
    '- Documented the --help flag.',
  ];
  const expected = [
    '--- EXPERIENCE ---',
    '2024 Graduate Engineer, C++ at A--B, Remote (09/2021 -- Present)',
    '- Documented the --help flag.',
  ].join('\n');
  for (const lines of [plain, pandoc]) {
    const cv = parseCvMarkdown(lines.join('\n'));
    assert.equal(formatAtsText(cv, { section: 'experience' }), expected);
  }
});

test('a bold company heading needs no location and a bold period needs no title', () => {
  const cv = parseCvMarkdown('## Experience\n### **A--B**\n**2020 – 2024**');
  assert.deepEqual(cv.experience, [{
    company: 'A--B', location: '', role: '', duration: '2020 – 2024', bullets: [],
  }]);
});

test('literal underscores and a year-leading subheading survive date detection', () => {
  const cv = parseCvMarkdown([
    '## Experience',
    '### acme__labs',
    '**Engineer (Node.js __dirname)**',
    '**2024 Graduate Program**',
    'Jan 2024 - Present',
  ].join('\n'));
  assert.deepEqual(cv.experience, [{
    company: 'acme__labs', location: '', role: 'Engineer (Node.js __dirname)',
    duration: 'Jan 2024 - Present', bullets: [],
  }]);
});

test('hard breaks with a preceding space preserve the role and dates', () => {
  const cv = parseCvMarkdown([
    '## Experience',
    '### Acme',
    '**Senior Engineer** \\',
    '**2020 - 2024** \\',
    '- Built tools.',
  ].join('\n'));
  assert.equal(formatAtsText(cv, { section: 'experience' }),
    '--- EXPERIENCE ---\nSenior Engineer at Acme (2020 - 2024)\n- Built tools.');
});

test('Pandoc escapes in bold titles export as literal punctuation', () => {
  const cv = parseCvMarkdown([
    '## Experience',
    '### Acme',
    '**Engineer (Node.js \\_\\_dirname)**',
  ].join('\n'));
  assert.equal(cv.experience[0].role, 'Engineer (Node.js __dirname)');
});

test('company headings keep literal underscores with or without a location', () => {
  for (const [heading, expected] of [
    ['acme__labs — Remote', 'acme__labs, Remote'],
    ['__acme__labs__ --- Remote', 'acme__labs, Remote'],
    ['**acme\\_\\_labs**', 'acme__labs'],
  ]) {
    const cv = parseCvMarkdown(`## Experience\n### ${heading}\n**Engineer**`);
    assert.equal(formatAtsText(cv, { section: 'experience' }),
      `--- EXPERIENCE ---\nEngineer at ${expected}`);
  }
});
