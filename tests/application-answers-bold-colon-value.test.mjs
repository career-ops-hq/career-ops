// tests/application-answers-bold-colon-value.test.mjs
//
// `1. **Skills:** Go **and:** Rust` is the question "Skills" with bold text in its
// answer. It used to be read up to the last `:**`, so the start of the answer
// became part of the question.
import assert from 'node:assert/strict';
import { pass, fail } from './helpers.mjs';
import {
  applicationAnswersContentHash,
  formatApplicationAnswersSection,
  parseApplicationAnswersHistory,
  parseApplicationAnswersSection,
  upsertApplicationAnswersSection,
} from '../application-answers.mjs';

function check(label, run) {
  try { run(); pass(label); } catch (error) { fail(`${label}: ${error.message}`); process.exitCode = 1; }
}

const read = (report) => parseApplicationAnswersSection(report, { strict: true });
const answersWith = (question, answer, path = 'old.pdf') => ({
  date: '2026-01-01',
  selections: [{ question, selection: answer }],
  fieldValues: [{ question, answer }, { question: 'City', answer: 'Berlin' }],
  files: [{ field: 'CV', path }],
});
/** The section as it was written before: three spaces in front of each extra line. */
const inOldForm = (report) => report.replace(/^\t/gm, '   ');

const QUESTIONS = ['Skills', 'Skills *', 'Skills:', '**Note:** which skills?', '**A:** and **B:** which?', '**Skills:**', 'Choose:**all** that apply', 'Skills :** required'];
const VALUES = [
  'Go **and:** Rust',
  '**Languages:** Go **Tools:** Make',
  '**Languages:**',
  '**Languages:**\nGo\n**Tools:** Make',
  'see **Build:**   Make',
  '1. **Other:** value',
  '**Languages:** Not recorded',
  'plain',
];

for (const question of QUESTIONS) {
  for (const answer of VALUES) {
    const name = `${JSON.stringify(question)} answered ${JSON.stringify(answer)}`;
    const answers = answersWith(question, answer);
    const report = `# Evaluation\n\n${formatApplicationAnswersSection(answers)}\n## Notes\n\nKeep notes.\n`;

    check(`${name} reads back as it was given, in both forms`, () => {
      for (const text of [report, inOldForm(report)]) {
        const { selections, fieldValues, files } = read(text);
        assert.deepEqual({ selections, fieldValues, files }, {
          selections: answers.selections, fieldValues: answers.fieldValues, files: answers.files,
        });
      }
    });

    check(`${name} is kept by a save that changes the file, and in the history`, () => {
      const saved = upsertApplicationAnswersSection(upsertApplicationAnswersSection(report, answers), answersWith(question, answer, 'new.pdf'));
      assert.deepEqual(read(saved).fieldValues, answers.fieldValues);
      assert.deepEqual(read(saved).files, [{ field: 'CV', path: 'new.pdf' }]);
      const [prior] = parseApplicationAnswersHistory(saved);
      assert.deepEqual([prior.selections, prior.fieldValues, prior.files], [answers.selections, answers.fieldValues, answers.files]);
    });
  }
}

check('a label with one stray ** still ends before the bold text of its value', () => {
  assert.deepEqual(read(formatApplicationAnswersSection(answersWith('Rate 2**3', 'see **Build:** Make'))).fieldValues[0],
    { question: 'Rate 2**3', answer: 'see **Build:** Make' });
});

check('a line typed by hand without a space after the label is still read', () => {
  const typed = formatApplicationAnswersSection(answersWith('Skills', 'Go')).replaceAll('**Skills:** Go', '**Skills:**Go');
  assert.equal(typed.includes('**Skills:**Go'), true);
  assert.deepEqual(read(typed).fieldValues[0], { question: 'Skills', answer: 'Go' });
});

// Written by the version that split at the last `:**`, hash included.
const SEALED = `# Evaluation

## Application Answers

**Date:** 2026-01-01
**State:** filled
**Version:** 1
**Content-Hash:** sha256:7689f5d770c5e3b1965a9fd066393f9910f22e734d109ce133d861b6049e57a0

### Free-text answers

- None captured.

### Selections made

1. **Shifts:** Prefer **Days:**

### Other field values

1. **Skills:** **Languages:**
\tGo, Rust
2. **Tools:** see **Build:**   Make

### Files used

1. **CV:** old.pdf
`;
const SEALED_ANSWERS = {
  selections: [{ question: 'Shifts', selection: 'Prefer **Days:**' }],
  fieldValues: [{ question: 'Skills', answer: '**Languages:**\nGo, Rust' }, { question: 'Tools', answer: 'see **Build:**   Make' }],
  files: [{ field: 'CV', path: 'old.pdf' }],
};

for (const [form, sealed] of [['the tab', SEALED], ['three spaces', inOldForm(SEALED)]]) {
  check(`a report sealed before, with ${form}, reads right and is not rewritten by the same answers`, () => {
    const { selections, fieldValues, files } = read(sealed);
    assert.deepEqual({ selections, fieldValues, files }, SEALED_ANSWERS);
    assert.equal(upsertApplicationAnswersSection(sealed, SEALED_ANSWERS), sealed);
  });

  check(`a change to a report sealed before, with ${form}, archives it as sealed, not as edited by hand`, () => {
    const updated = upsertApplicationAnswersSection(sealed, { ...SEALED_ANSWERS, files: [{ field: 'CV', path: 'new.pdf' }] });
    const history = parseApplicationAnswersHistory(updated);
    assert.equal(history.length, 1);
    assert.ok(sealed.includes(history[0].contentHash), history[0].contentHash);
    assert.equal(history[0].provenance, null);
    assert.deepEqual(history[0].fieldValues, SEALED_ANSWERS.fieldValues);
    assert.deepEqual(history[0].selections, SEALED_ANSWERS.selections);
  });
}

check('the same answers get the hash they got before', () => {
  assert.ok(SEALED.includes(applicationAnswersContentHash(SEALED_ANSWERS)));
});

check('a sealed value with bold text on two lines is not taken for a hand edit', () => {
  const answers = answersWith('Skills', '**Languages:**\n**Tools:**');
  const sealed = upsertApplicationAnswersSection('# Evaluation\n', answers);
  assert.equal(upsertApplicationAnswersSection(sealed, answers), sealed);
  const [prior] = parseApplicationAnswersHistory(upsertApplicationAnswersSection(sealed, answersWith('Skills', '**Languages:**\n**Tools:**', 'new.pdf')));
  assert.equal(prior.provenance, null);
  assert.ok(sealed.includes(prior.contentHash), prior.contentHash);
});

check('a value edited by hand after sealing is still archived as edited', () => {
  const edited = SEALED.replace('Go, Rust', 'Go, Zig');
  const [prior] = parseApplicationAnswersHistory(upsertApplicationAnswersSection(edited, SEALED_ANSWERS));
  assert.match(prior.provenance, /^edited after sealing/);
  assert.equal(prior.fieldValues[0].answer, '**Languages:**\nGo, Zig');
});
