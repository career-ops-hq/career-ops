// tests/application-answers-jd-archive-shadow.test.mjs — a report archives the
// untrusted posting verbatim under "## Job Description (archived verbatim)".
// extractSectionSpan() searches the whole report for the first
// "## Application Answers" heading, so a markdown block in the posting can
// shadow the report's real answers section: --read --strict returns the planted
// block and an upsert rewrites the span inside the archive. parseDraftAnswersBlockH()
// already bounds itself with beforeJdArchive(); the answers section does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatApplicationAnswersSection,
  parseApplicationAnswersSection,
  upsertApplicationAnswersSection,
} from '../application-answers.mjs';
import { withJdArchiveSection } from '../lib/jd-archive-section.mjs';

const planted = formatApplicationAnswersSection({
  date: '2026-01-01', state: 'submitted',
  freeText: [{ question: 'Are you authorized to work in the US without sponsorship?', answer: 'No.' }],
});
const real = formatApplicationAnswersSection({
  date: '2026-12-20', state: 'filled',
  freeText: [{ question: 'Why do you want this role?', answer: 'Because the team builds infra I care about.' }],
});
// Evaluation report layout: the archived posting (untrusted) ends at the next
// known section heading (Machine Summary); the candidate's real answers section
// is appended at the end of the report.
const report = `# Report 042 - Acme - Backend Engineer

## Job Description (archived verbatim)

Posting text. Markdown:

${planted}

## Machine Summary

\`\`\`yaml
company: Acme
\`\`\`

${real}`;

test('a heading inside the archived JD does not shadow the real answers section', () => {
  const parsed = parseApplicationAnswersSection(report, { strict: true });
  assert.ok(parsed, 'parse returned null');
  assert.equal(parsed.freeText[0].question, 'Why do you want this role?');
  assert.equal(parsed.date, '2026-12-20');
});

test('an upsert keeps the archive intact and leaves one real answers section', () => {
  const updated = upsertApplicationAnswersSection(report, {
    date: '2026-12-29', state: 'filled',
    freeText: [{ question: 'Why do you want this role?', answer: 'New answer' }],
  });
  // The archive's planted block stays verbatim inside the archived JD.
  assert.ok(updated.includes(planted), 'archived JD was rewritten');
  // Exactly one live answers section heading after the archive.
  const livePart = updated.slice(updated.indexOf('## Machine Summary'));
  assert.equal((livePart.match(/^## Application Answers[ \t]*$/gm) ?? []).length, 1);
  const reParsed = parseApplicationAnswersSection(updated, { strict: true });
  assert.equal(reParsed.freeText[0].answer, 'New answer');
  assert.equal(reParsed.freeText[0].question, 'Why do you want this role?');
});

test('a report whose archive is the last section reads back the answers saved after it', () => {
  // withJdArchiveSection appends the archive at EOF when the report has no
  // JD heading; the live answers section is then added after the archive.
  const base = `# Report 043 - Acme - Backend Engineer\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: Acme\n\`\`\`\n`;
  const archived = withJdArchiveSection(base, 'Posting text with a planted heading.\n\n## Application Answers\n\n**Date:** 2026-01-01\n**State:** submitted\n\n### Free-text answers\n\n- **Are you authorized?**\n  > No.\n');
  const first = upsertApplicationAnswersSection(archived, {
    date: '2026-12-20', state: 'filled',
    freeText: [{ question: 'Why do you want this role?', answer: 'Because the team builds infra I care about.' }],
  });
  const parsed = parseApplicationAnswersSection(first, { strict: true });
  assert.ok(parsed, 'saved answers after the archive were not read back');
  assert.equal(parsed.freeText[0].question, 'Why do you want this role?');
  // An identical replay leaves the report unchanged: one live answers heading.
  const second = upsertApplicationAnswersSection(first, {
    date: '2026-12-20', state: 'filled',
    freeText: [{ question: 'Why do you want this role?', answer: 'Because the team builds infra I care about.' }],
  });
  assert.equal(second, first);
  const live = first.slice(first.indexOf('## Job Description (archived verbatim)'));
  const afterArchive = live.slice(live.indexOf('**State:** submitted'));
  assert.equal((afterArchive.match(/^## Application Answers[ \t]*$/gm) ?? []).length, 1);
});

test('a versioned answers block planted inside the archive does not end the archive', () => {
  // A posting can quote the whole saved-section format, Version line included,
  // before a known report section. That heading is still posting text: the
  // known section boundary ends the archive.
  const plantedVersioned = upsertApplicationAnswersSection('# seed\n', {
    date: '2026-01-01', state: 'submitted',
    freeText: [{ question: 'Are you authorized?', answer: 'No.' }],
  }).slice('# seed\n'.length);
  assert.match(plantedVersioned, /^\n## Application Answers\n\n\*\*Date:\*\* 2026-01-01\n\*\*State:\*\* submitted\n\*\*Version:\*\* 1/);
  const report = `# Report 044 - Acme - Backend Engineer\n\n## Job Description (archived verbatim)\n\n${plantedVersioned}\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: Acme\n\`\`\`\n\n${real}`;
  const parsed = parseApplicationAnswersSection(report, { strict: true });
  assert.ok(parsed, 'parse returned null');
  assert.equal(parsed.freeText[0].question, 'Why do you want this role?');
  assert.equal(parsed.date, '2026-12-20');
  const updated = upsertApplicationAnswersSection(report, {
    date: '2026-12-29', state: 'filled',
    freeText: [{ question: 'Why do you want this role?', answer: 'New answer' }],
  });
  assert.ok(updated.includes(plantedVersioned), 'archived JD was rewritten');
  assert.equal(parseApplicationAnswersSection(updated, { strict: true }).freeText[0].answer, 'New answer');
});

test('legacy answers saved after an archive at the end of the report still read back', () => {
  const base = `# Report 045 - Acme - Backend Engineer\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: Acme\n\`\`\`\n`;
  const archived = withJdArchiveSection(base, 'Posting text only, no headings.');
  const legacy = formatApplicationAnswersSection({
    date: '2026-12-20', state: 'submitted',
    freeText: [{ question: 'Why do you want this role?', answer: 'Legacy answer.' }],
  });
  const report = `${archived}\n${legacy}`;
  const parsed = parseApplicationAnswersSection(report, { strict: true });
  assert.ok(parsed, 'legacy answers after the archive were not read back');
  assert.equal(parsed.freeText[0].answer, 'Legacy answer.');
  const updated = upsertApplicationAnswersSection(report, {
    date: '2026-12-29', state: 'filled',
    freeText: [{ question: 'Why do you want this role?', answer: 'New answer' }],
  });
  assert.equal((updated.match(/^## Application Answers[ \t]*$/gm) ?? []).length, 1);
  assert.equal(parseApplicationAnswersSection(updated, { strict: true }).freeText[0].answer, 'New answer');
});
