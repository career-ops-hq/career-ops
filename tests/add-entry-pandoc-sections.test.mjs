// tests/add-entry-pandoc-sections.test.mjs — `add` finds a cv.md section whose
// heading came from Pandoc (`## **[Projects]{.smallcaps}**`, `## Projects {#projects}`).
//
// locateSection() compared the raw heading text, so a Pandoc span or attribute
// block kept the section from ever matching. Re-adding an entry that was
// already there reported "added" and appended a second `## Projects` at the
// end of the file, and a new role opened a second Experience section after
// Skills. lib/cv-markdown.mjs, which every cv.md check reads through, reads
// those headings as plain "Projects" and "Professional Experience".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAdd, locateSection } from '../add-entry.mjs';
import { findExperienceSections } from '../lib/cv-markdown.mjs';

const cv = (h) => `# Jane Doe

${h('Professional Experience')}

### **Acme Health, Inc.** --- New York, NY

**Senior Director, Platform Engineering**\\
**09/2021 -- Present**

-   Led the platform team

${h('Projects')}

-   **FraudShield** (Open Source) -- Real-time fraud detection

${h('Skills')}

-   Python, Go
`;

const HEADINGS = {
  plain: (t) => `## ${t}`,
  smallcaps: (t) => `## **[${t}]{.smallcaps}**`,
  attributes: (t) => `## ${t} {#${t.toLowerCase().replace(/\s+/g, '-')}}`,
};

const project = (dedupKey, entry) => ({ cv: { section: 'Projects', dedupKey, entry } });
const level2 = (text) => text.split('\n').filter((line) => /^##\s/.test(line));

test('every heading form locates the section', () => {
  for (const [form, h] of Object.entries(HEADINGS)) {
    const loc = locateSection(cv(h), 'Projects');
    assert.ok(loc, form);
    assert.equal(loc.heading, h('Projects'), form);
    assert.match(loc.body, /FraudShield/, form);
    assert.doesNotMatch(loc.body, /Python, Go/, form);
  }
});

test('re-adding an entry under a Pandoc heading is a duplicate, and the file is unchanged', () => {
  for (const [form, h] of Object.entries(HEADINGS)) {
    const text = cv(h);
    const out = applyAdd(project('FraudShield', '- **FraudShield** (Open Source) -- Real-time fraud detection'), { cvText: text });
    assert.equal(out.result.cv.status, 'duplicate', form);
    assert.equal(out.cv, text, form);
  }
});

test('a new entry lands inside the Pandoc section, not in a second one', () => {
  for (const [form, h] of Object.entries(HEADINGS)) {
    const text = cv(h);
    const out = applyAdd(project('Ledger', '- **Ledger** -- Double-entry bookkeeping CLI'), { cvText: text });
    assert.equal(out.result.cv.status, 'added', form);
    assert.deepEqual(level2(out.cv), level2(text), form);
    const at = out.cv.indexOf('**Ledger**');
    assert.ok(at > out.cv.indexOf(h('Projects')) && at < out.cv.indexOf(h('Skills')), form);
  }
});

test('a new role joins the Pandoc Experience section', () => {
  const text = cv(HEADINGS.smallcaps);
  const role = { cv: { section: 'Professional Experience', dedupKey: 'Globex', entry: '### Globex -- Remote\n\n**Staff Engineer**\n2025 -- Present\n\n- Leads payments' } };
  const out = applyAdd(role, { cvText: text });
  assert.equal(out.result.cv.status, 'added');
  assert.deepEqual(level2(out.cv), level2(text));
  assert.equal(findExperienceSections(out.cv).length, 1);
});

test('a heading indented up to three spaces ends the section, as it starts one', () => {
  // `   ## Skills` is a level-two heading to lib/cv-markdown.mjs (and to
  // CommonMark). Read as body text, it let Projects run on through Skills: a
  // bold Skills entry made a new project a duplicate, or the project landed
  // under Skills.
  const indented = (t) => (t === 'Skills' ? `   ## ${t}` : HEADINGS.smallcaps(t));
  const text = cv(indented).replace('-   Python, Go', '-   **Ledger**, Python, Go');
  assert.doesNotMatch(locateSection(text, 'Projects').body, /Python, Go/);

  const out = applyAdd(project('Ledger', '- **Ledger** -- Double-entry bookkeeping CLI'), { cvText: text });
  assert.equal(out.result.cv.status, 'added');
  const at = out.cv.indexOf('**Ledger** --');
  assert.ok(at > out.cv.indexOf(indented('Projects')) && at < out.cv.indexOf(indented('Skills')));
});

test('control: a section that is absent is still created at the end', () => {
  const text = cv(HEADINGS.smallcaps);
  const out = applyAdd({ cv: { section: 'Awards', dedupKey: 'Hackathon', entry: '- **Hackathon** -- First place, 2024' } }, { cvText: text });
  assert.equal(out.result.cv.status, 'added');
  assert.deepEqual(level2(out.cv), [...level2(text), '## Awards']);
});
