import assert from 'node:assert/strict';
import { pass, fail } from './helpers.mjs';
import { formatApplicationAnswersSection, parseApplicationAnswersHistory, parseApplicationAnswersSection, upsertApplicationAnswersSection } from '../application-answers.mjs';

function check(label, run) {
  try { run(); pass(label); } catch (error) { fail(`${label}: ${error.message}`); process.exitCode = 1; }
}

const example = { date: '2026-01-01', files: [{ field: 'CV', path: 'output/example.pdf' }] };
const actual = { date: '2026-02-02', files: [{ field: 'CV', path: 'output/actual.pdf' }] };
const replacement = { date: '2026-03-03', files: [{ field: 'CV', path: 'output/updated.pdf' }] };

for (const [open, close] of [['```markdown', '```'], ['~~~markdown', '~~~'], ['````markdown', '````']]) {
  const archived = `# Evaluation\n\n## Archived job description\n\nKeep this verbatim example:\n${open}\n${formatApplicationAnswersSection(example)}${open.startsWith('````') ? '\n```\n' : ''}\n${close}\n\nKeep the remaining job description.\n`;

  check(`read ignores the ${open} example before the actual answers`, () => {
    const report = `${archived}\n${formatApplicationAnswersSection(actual)}\n## Notes\nKeep notes.\n`;
    assert.deepEqual(parseApplicationAnswersSection(report, { strict: true }), {
      date: actual.date, state: 'filled', freeText: [], selections: [], fieldValues: [], files: actual.files,
    });
  });

  check(`update preserves the archived ${open} example and following notes`, () => {
    const report = `${archived}\n${formatApplicationAnswersSection(actual)}\n## Notes\nKeep notes.\n`;
    const updated = upsertApplicationAnswersSection(report, replacement);
    assert.ok(updated.startsWith(archived), updated);
    assert.ok(updated.endsWith('## Notes\nKeep notes.\n'), updated);
    assert.deepEqual(parseApplicationAnswersSection(updated, { strict: true }).files, replacement.files);
    const currentOnly = updated.split('### Version history')[0];
    assert.ok(!currentOnly.includes('output/actual.pdf'));
    const history = parseApplicationAnswersHistory(updated);
    assert.equal(history.length, 1);
    assert.deepEqual(history[0].files, actual.files);
  });

  check(`a ${open} example alone is not a saved application snapshot`, () => {
    assert.equal(parseApplicationAnswersSection(archived), null);
    const updated = upsertApplicationAnswersSection(archived, replacement);
    assert.ok(updated.startsWith(archived), updated);
    assert.deepEqual(parseApplicationAnswersSection(updated, { strict: true }).files, replacement.files);
  });
}

check('an unclosed example fence is never rewritten as saved answers', () => {
  const report = `# Evaluation\n\n\`\`\`markdown\n${formatApplicationAnswersSection(example)}`;
  assert.equal(parseApplicationAnswersSection(report), null);
});

// An archived posting or a cut-off summary can leave a code block open. A section
// added after it was part of that block: the save succeeded, no reader found the
// answers, and every later save added one more section.
const headings = (text) => text.match(/^## Application Answers$/gm) ?? [];

for (const open of ['```', '~~~', '````markdown', '   ```js']) {
  const marker = open.trim().replace(/[a-z]+$/, '');
  const report = `# Evaluation\n\n## Archived job description\n\n${open}\nnpm install\n\n## Benefits\n`;

  check(`answers saved after an unclosed ${JSON.stringify(open)} block read back`, () => {
    const saved = upsertApplicationAnswersSection(report, actual);
    assert.ok(saved.startsWith(`${report.trimEnd()}\n${marker}\n\n## Application Answers\n`), saved);
    assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true })?.files, actual.files);
  });

  check(`a second save after an unclosed ${JSON.stringify(open)} block updates the same section`, () => {
    const saved = upsertApplicationAnswersSection(upsertApplicationAnswersSection(report, actual), replacement);
    assert.equal(headings(saved).length, 1);
    assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true })?.files, replacement.files);
    assert.deepEqual(parseApplicationAnswersHistory(saved).map((entry) => entry.files), [actual.files]);
  });
}

check('a code block added after the answers does not hide them', () => {
  const saved = upsertApplicationAnswersSection('# Evaluation\n\n```\nnpm install\n', actual);
  const extended = `${saved}\n## Machine Summary\n\n\`\`\`yaml\nscore: 4\n\`\`\`\n`;
  assert.deepEqual(parseApplicationAnswersSection(extended, { strict: true })?.files, actual.files);
});

check('sections already hidden in an unclosed block stay as they are, and the next save reads back', () => {
  const hidden = `# Evaluation\n\n\`\`\`\nnpm install\n\n${formatApplicationAnswersSection(example)}\n${formatApplicationAnswersSection(actual)}`;
  const saved = upsertApplicationAnswersSection(hidden, replacement);
  assert.ok(saved.startsWith(`${hidden.trimEnd()}\n\`\`\`\n\n`), saved);
  assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true })?.files, replacement.files);
  const again = upsertApplicationAnswersSection(saved, actual);
  assert.equal(headings(again).length, 3);
  assert.deepEqual(parseApplicationAnswersSection(again, { strict: true })?.files, actual.files);
});

check('the closing line keeps the line endings of a CRLF report', () => {
  const saved = upsertApplicationAnswersSection('# Evaluation\r\n\r\n```\r\nnpm install\r\n', actual);
  assert.ok(saved.includes('npm install\r\n```\r\n\r\n## Application Answers\r\n'), saved);
  assert.ok(!/[^\r]\n/.test(saved));
  assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true })?.files, actual.files);
});

check('a report whose code blocks are all closed gets no extra line', () => {
  for (const body of ['Notes.', '```\nnpm install\n```', '~~~\n```\n~~~', '```inline``` text']) {
    const report = `# Evaluation\n\n${body}\n`;
    assert.ok(upsertApplicationAnswersSection(report, actual).startsWith(`${report}\n## Application Answers\n`), body);
  }
});

// trimEnd() also drops characters that keep a closing line from counting as one.
for (const tail of ['\u00a0', '\f']) {
  check(`a closing line followed by ${JSON.stringify(tail)} is not closed a second time`, () => {
    const saved = upsertApplicationAnswersSection(`# Evaluation\n\n\`\`\`\nnpm install\n\`\`\`${tail}\n`, actual);
    assert.ok(saved.startsWith('# Evaluation\n\n```\nnpm install\n```\n\n## Application Answers\n'), saved);
    assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true })?.files, actual.files);
  });
}
