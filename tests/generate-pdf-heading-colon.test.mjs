// tests/generate-pdf-heading-colon.test.mjs — the PDF section checks read a
// cv.md heading that ends in a colon as the section it names.
//
// sectionKey() kept the colon, so `## Professional Summary:` was the section
// "professional summary:" rather than "summary", and matched no rendered
// section title:
// - `locked_sections: [summary]` threw "not found in cv.md";
// - `locked_sections: ["Professional Summary:"]` threw "was modified" for an
//   untouched section, since no rendered title had that key;
// - the order check had nothing to compare and passed a scrambled render.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCvSectionOrder, validateLockedSections, sectionKey } from '../generate-pdf.mjs';

const cv = `# Jane Doe

## Professional Summary:

Platform engineer who built the payments ledger.

## Experience:

- Engineer at Acme, 2020 to present

## Education：

- BS Computer Science, State University (2016)
`;

const section = (title, body) => `<h2 class="section-title">${title}</h2>\n<p>${body}</p>\n`;
const summary = section('Professional Summary', 'Platform engineer who built the payments ledger.');
const experience = section('Experience', 'Engineer at Acme, 2020 to present');
const education = section('Education', 'BS Computer Science, State University (2016)');

test('a trailing colon or full-width colon is not part of the section key', () => {
  assert.equal(sectionKey('Professional Summary:'), 'summary');
  assert.equal(sectionKey('Experience :'), 'experience');
  assert.equal(sectionKey('Education：'), 'education');
  assert.equal(sectionKey('**Skills:**'), 'skills');
});

test('a colon heading can be locked by its canonical key', () => {
  assert.doesNotThrow(() => validateLockedSections(summary + experience + education, cv, ['summary', 'education']));
});

test('a colon heading can be locked by its own title', () => {
  assert.doesNotThrow(() => validateLockedSections(summary + experience, cv, [sectionKey('Professional Summary:')]));
});

test('a locked colon section that was rewritten still fails', () => {
  const rewritten = section('Professional Summary', 'Visionary leader of global payments.');
  assert.throws(() => validateLockedSections(rewritten + experience, cv, ['summary']), /Locked section 'summary' was modified/);
});

test('the order check compares colon headings with the rendered titles', () => {
  const scrambled = experience + summary + education;
  assert.throws(() => validateCvSectionOrder(scrambled, cv), /section order diverges/);
  assert.doesNotThrow(() => validateCvSectionOrder(summary + experience + education, cv));
});
