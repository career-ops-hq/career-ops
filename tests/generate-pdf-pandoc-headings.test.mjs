// tests/generate-pdf-pandoc-headings.test.mjs — the PDF section checks read a
// Pandoc-converted cv.md's headings as the sections they name.
//
// validateCvSectionOrder() and validateLockedSections() matched cv.md headings
// with their own regex, so `## **[Education]{.smallcaps}**` was the section
// "[education]{.smallcaps}" and `## Education {#education}` was
// "education {#education}". Neither matched a rendered section title:
// - the order check found nothing to compare and stopped, so a scrambled render
//   passed it silently;
// - every `locked_sections` key threw "not found in cv.md", failing every PDF.
// lib/cv-markdown.mjs, which the cv.md checks read through, reads those
// headings as plain "Education" (#4879).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCvSectionOrder, validateLockedSections } from '../generate-pdf.mjs';

const cv = (h, education = '- BS Computer Science, State University (2016)') => `# Jane Doe

${h('Professional Summary')}

Platform engineer.

${h('Professional Experience')}

### Acme -- Remote

**Engineer**
2020 -- Present

- Built the ledger

${h('Education')}

${education}

${h('Skills')}

- Python, Go
`;

const HEADINGS = {
  plain: (t) => `## ${t}`,
  smallcaps: (t) => `## **[${t}]{.smallcaps}**`,
  attributes: (t) => `## ${t} {#${t.toLowerCase().replace(/\s+/g, '-')} .unnumbered}`,
};

const sec = (title, inner) => `<div class="section"><div class="section-title">${title}</div>${inner}</div>`;
// Diverges from cv.md's order and from the canonical tailoring order.
const scrambled = sec('Skills', '<p>Python, Go</p>') + sec('Education', '<p>BS Computer Science, State University (2016)</p>')
  + sec('Work Experience', '<p>Acme</p>') + sec('Professional Summary', '<p>Platform engineer.</p>');
const faithful = sec('Professional Summary', '<p>Platform engineer.</p>') + sec('Work Experience', '<p>Acme</p>')
  + sec('Education', '<ul><li>BS Computer Science, State University (2016)</li></ul>') + sec('Skills', '<p>Python, Go</p>');
const edited = faithful.replace('State University (2016)', 'Ivy University (2016)');

test('a scrambled render is caught under every heading form', () => {
  for (const [form, h] of Object.entries(HEADINGS)) {
    assert.throws(() => validateCvSectionOrder(scrambled, cv(h)), /CV section order diverges from cv\.md/, form);
    assert.doesNotThrow(() => validateCvSectionOrder(faithful, cv(h)), form);
  }
});

test('a locked section is found, and checked, under every heading form', () => {
  for (const [form, h] of Object.entries(HEADINGS)) {
    assert.doesNotThrow(() => validateLockedSections(faithful, cv(h), ['education']), form);
    assert.throws(() => validateLockedSections(edited, cv(h), ['education']), /Locked section 'education' was modified/, form);
  }
});

test('a Pandoc span in a locked section is compared as the text it shows', () => {
  const pandocBody = '-   BS Computer Science, [State University]{.smallcaps} (2016)\\';
  assert.doesNotThrow(() => validateLockedSections(faithful, cv(HEADINGS.smallcaps, pandocBody), ['education']));
  assert.throws(() => validateLockedSections(edited, cv(HEADINGS.smallcaps, pandocBody), ['education']), /was modified/);
});

test('a body span that wraps the hashes is body text, not the end of the section', () => {
  // `[## Honors]{.smallcaps}` is a smallcaps span in Education's body. Read as
  // a heading, it ended Education before the degree, so the locked section was
  // empty in cv.md and a render that dropped the degree compared equal to it.
  const source = cv(HEADINGS.plain, '[## Honors]{.smallcaps}\n\n- BS Computer Science, State University (2016)');
  const render = (education) => sec('Professional Summary', '<p>Platform engineer.</p>') + sec('Work Experience', '<p>Acme</p>')
    + sec('Education', education) + sec('Skills', '<p>Python, Go</p>');
  assert.doesNotThrow(() => validateLockedSections(render('<p>Honors</p><ul><li>BS Computer Science, State University (2016)</li></ul>'), source, ['education']));
  assert.throws(() => validateLockedSections(render(''), source, ['education']), /Locked section 'education' was modified/);
});

test('literal braces that end a title stay in it; only an attribute block is markup', () => {
  // `{C++, Python}` holds no Pandoc attribute, so it is part of the title, and
  // the configured key "Tools {C++, Python}" (folded as readLockedSections
  // folds it) still names this section.
  const source = '# Jane Doe\n\n## Tools {C++, Python}\n\n- Compilers, profilers\n';
  const render = sec('Tools {C++, Python}', '<p>Compilers, profilers</p>');
  assert.doesNotThrow(() => validateLockedSections(render, source, ['tools {c++, python}']));
  assert.throws(() => validateLockedSections(render.replace('profilers', 'debuggers'), source, ['tools {c++, python}']), /was modified/);
  for (const block of ['{#tools}', '{.unnumbered}', '{-}', '{#tools .unnumbered lang=en}', '{data-label="dev tools"}']) {
    const attributed = source.replace('{C++, Python}', block);
    assert.doesNotThrow(() => validateLockedSections(sec('Tools', '<p>Compilers, profilers</p>'), attributed, ['tools']), block);
  }
});

test('control: a locked key cv.md does not have is still refused', () => {
  assert.throws(() => validateLockedSections(faithful, cv(HEADINGS.smallcaps), ['awards']), /locked_section 'awards' not found in cv\.md/);
});
