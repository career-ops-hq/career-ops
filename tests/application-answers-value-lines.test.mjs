// tests/application-answers-value-lines.test.mjs
//
// A line of a form value is the user's text. One that starts with `# ` used to
// end the saved section, and one that opens a code block hid the groups after
// it, so a later save reported success and changed nothing, or was refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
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
const withValue = (answer, path = 'old.pdf') => ({
  date: '2026-01-01',
  selections: [{ question: 'Shift', selection: answer }],
  fieldValues: [{ question: 'Skills', answer }],
  files: [{ field: 'CV', path }],
});
/** The section as it was written before: three spaces in front of each extra line. */
const inOldForm = (report) => report.replace(/^\t/gm, '   ');

const VALUES = {
  'a # line': 'List:\n# Leadership\nMore',
  'a ## line after a blank line': 'List:\n\n## Leadership',
  'a line named like a group': 'List:\n### Files used\n## Application Answers',
  'an open code block': 'Code:\n```\nx',
  'a code block that starts on the first line': '```\n# x\n```',
  'an open ~~~ block': 'Code:\n~~~\n# x',
  'its own indentation': 'List:\n    # four\n\t# tab\n   three\n one',
};

for (const [name, answer] of Object.entries(VALUES)) {
  const report = `# Evaluation\n\nBody.\n\n${formatApplicationAnswersSection(withValue(answer))}\n## Notes\n\nKeep notes.\n`;

  for (const [form, text] of [['', report], [' in the old form', inOldForm(report)]]) {
    check(`a value with ${name}${form} reads back whole`, () => {
      const saved = read(text);
      assert.equal(saved.selections[0].selection, answer);
      assert.equal(saved.fieldValues[0].answer, answer);
      assert.deepEqual(saved.files, [{ field: 'CV', path: 'old.pdf' }]);
    });

    check(`another file next to a value with ${name}${form} is saved`, () => {
      const updated = upsertApplicationAnswersSection(text, withValue(answer, 'new.pdf'));
      assert.deepEqual(read(updated).files, [{ field: 'CV', path: 'new.pdf' }]);
      assert.equal(read(updated).fieldValues[0].answer, answer);
      assert.equal(updated.split('### Version history')[0].includes('old.pdf'), false, updated);
      const [prior] = parseApplicationAnswersHistory(updated);
      assert.equal(prior.fieldValues[0].answer, answer);
      assert.deepEqual(prior.files, [{ field: 'CV', path: 'old.pdf' }]);
      assert.ok(updated.endsWith('\n## Notes\n\nKeep notes.\n'), updated);
    });
  }

  check(`no line of a value with ${name} can open a heading or a code block`, () => {
    const section = formatApplicationAnswersSection(withValue(answer));
    const markup = section.split('\n').filter((line) => /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3}|~{3})/.test(line));
    assert.deepEqual(markup, ['## Application Answers', '### Free-text answers', '### Selections made', '### Other field values', '### Files used']);
  });
}

// Written by the version before the indent changed, hash included.
const SEALED = `# Evaluation

Body.

## Application Answers

**Date:** 2026-01-01
**State:** filled
**Version:** 1
**Content-Hash:** sha256:5793697010160c55125bea15426d43aa8704086f49e8e8b9aa3213be2f37c6e0

### Free-text answers

- None captured.

### Selections made

1. **Shifts:** Days
   Nights

### Other field values

1. **Skills:** Tools:
     - Go
   ${''}
   \tMake
   \`\`\`
   code
   \`\`\`

### Files used

1. **CV:** old.pdf
`;
const SEALED_ANSWERS = {
  selections: [{ question: 'Shifts', selection: 'Days\nNights' }],
  fieldValues: [{ question: 'Skills', answer: 'Tools:\n  - Go\n\n\tMake\n```\ncode\n```' }],
  files: [{ field: 'CV', path: 'old.pdf' }],
};

check('a report sealed before the indent changed still matches its hash and is not rewritten', () => {
  assert.ok(SEALED.includes(applicationAnswersContentHash(SEALED_ANSWERS)));
  assert.equal(upsertApplicationAnswersSection(SEALED, SEALED_ANSWERS), SEALED);
});

check('a change to such a report archives it as sealed, not as edited by hand', () => {
  const updated = upsertApplicationAnswersSection(SEALED, { ...SEALED_ANSWERS, files: [{ field: 'CV', path: 'new.pdf' }] });
  const [prior] = parseApplicationAnswersHistory(updated);
  assert.equal(prior.contentHash, applicationAnswersContentHash(SEALED_ANSWERS));
  assert.equal(prior.provenance, null);
  assert.deepEqual(prior.fieldValues, SEALED_ANSWERS.fieldValues);
});

// The hash that version stored for a value it cut short: that of the short text.
const sealedShort = (answers, hash) => inOldForm(upsertApplicationAnswersSection('# Evaluation\n', answers))
  .replace(/sha256:[0-9a-f]{64}/, `sha256:${hash}`);

check('a section sealed with a value cut short is archived whole, and not called edited only', () => {
  const answers = withValue(VALUES['a # line']);
  const old = sealedShort(answers, '7ef0c7a317af4d6c2ca136d6748d2d15c9817c10f897cbd7d14680ded3193335');
  assert.equal(upsertApplicationAnswersSection(old, answers), old);
  const [prior] = parseApplicationAnswersHistory(upsertApplicationAnswersSection(old, withValue(VALUES['a # line'], 'new.pdf')));
  assert.equal(prior.fieldValues[0].answer, VALUES['a # line']);
  assert.deepEqual(prior.files, answers.files);
  assert.match(prior.provenance, /or sealed with a value cut short/);
});

check('a section already saved with an open code block can still be marked submitted', () => {
  const answers = withValue(VALUES['an open code block']);
  const old = sealedShort(answers, '0de474697e3561e2dbd2b7ad6eecc5dd21f810cec12b8ae811a3dd395579e1be');
  const updated = upsertApplicationAnswersSection(old, { ...answers, state: 'submitted' });
  assert.equal(read(updated).state, 'submitted');
  assert.deepEqual(read(updated).files, answers.files);
  assert.deepEqual(parseApplicationAnswersHistory(updated), []);
});

// An editor can strip the spaces of a blank line, or put the closing line at the margin.
for (const [name, block] of [
  ['an empty line', '   ```\n   a\n\n   # b\n   ```'],
  ['an empty line and its closing line at the margin', '   ```\n   a\n\n   b\n```'],
]) {
  for (const [kind, sealed] of [['sealed', true], ['unversioned', false]]) {
    check(`a code block with ${name} in an old value (${kind}) does not hide what follows`, () => {
      const answers = withValue('Code:\nBLOCK');
      const made = sealed ? upsertApplicationAnswersSection('', answers) : formatApplicationAnswersSection(answers);
      const old = `# Evaluation\n\n${inOldForm(made).replaceAll('   BLOCK', block)}\n## Notes\n\nKeep notes.\n`;
      assert.deepEqual(parseApplicationAnswersSection(old).files, answers.files);
      const save = () => upsertApplicationAnswersSection(old, withValue('Changed', 'new.pdf'));
      // A line at the margin is unreadable, so the save is refused, naming nothing of the next section.
      if (block.endsWith('\n```')) return assert.throws(save, /unreadable (?!.*notes)/i);
      const updated = save();
      assert.ok(updated.endsWith('\n## Notes\n\nKeep notes.\n'), updated);
    });
  }
}

// Edited by hand: the files group is gone, and only entry-like lines follow the heading.
check('a section after an answers section without its files group is not read as a value', () => {
  const made = formatApplicationAnswersSection(withValue('One\ntwo'));
  const notes = '\n   ## Contacts\n1. **Recruiter:** Ann\n';
  const old = inOldForm(made.slice(0, made.indexOf('\n### Files used'))) + notes;
  assert.equal(read(old).fieldValues[0].answer, 'One\ntwo');
  assert.ok(upsertApplicationAnswersSection(old, withValue('Changed')).endsWith(notes));
});

// Edited by hand: the files group is gone, and the next section, set in, has one of its own.
for (const [kind, answer, gap] of [
  ['', 'One\ntwo', ''], [', also when the value has a # line', 'One\n# Lead', ''], [', also with a space on it', 'One\ntwo', ' '],
]) {
  check(`a section typed after an empty line is not read as a value${kind}`, () => {
    const made = inOldForm(formatApplicationAnswersSection(withValue(answer)));
    const notes = `\n   ## Portfolio\n   Links\n\n### Files used\n\n1. **Site:** site.pdf\n\n## Notes\n\nKeep\n`;
    const old = made.slice(0, made.indexOf('\n### Files used')) + gap + notes;
    assert.doesNotMatch(JSON.stringify(read(old)), /Portfolio|site\.pdf/);
    assert.ok(upsertApplicationAnswersSection(old, withValue('Changed')).endsWith(notes));
  });
}

// Edited by hand: the files group was moved in front of the values.
check('a section after answers whose last group is a value is not read as a value', () => {
  const made = inOldForm(formatApplicationAnswersSection(withValue('One\ntwo')));
  const at = ['### Selections made', '### Files used'].map((heading) => made.indexOf(heading));
  const notes = '\n   ## Contacts\n   Ann\n';
  const old = `${made.slice(0, at[0])}${made.slice(at[1]).trimEnd()}\n\n${made.slice(...at).trimEnd()}\n${notes}`;
  assert.equal(read(old).fieldValues[0].answer, 'One\ntwo');
  assert.ok(upsertApplicationAnswersSection(old, withValue('Changed')).endsWith(notes));
});

// Edited by hand: a note at the margin, which no group can hold.
check('a line that would go unread keeps an old value from being looked past', () => {
  const old = inOldForm(formatApplicationAnswersSection({ ...withValue('x'), fieldValues: [{ question: 'Skills', answer: 'List:\n# Lead' }] }))
    .replace('   # Lead\n', '   # Lead\n\nKeep this note.\n').replace(/^\*\*(?:Version|Content-Hash):.*\n/gm, '');
  assert.match(old, /# Lead\n\nKeep this note\./);
  assert.match(upsertApplicationAnswersSection(old, withValue('Changed')), /# Lead\n\nKeep this note\./);
});

// Edited by hand: the block opened in the value and the one in the history pair up.
check('an open code block in the history does not hide what follows an old value', () => {
  const twice = upsertApplicationAnswersSection(upsertApplicationAnswersSection('# Evaluation\n', withValue('One')), {
    ...withValue('x', 'two.pdf'), selections: [], fieldValues: [{ question: 'Skills', answer: 'Code:\n```\nx' }],
  });
  const old = `${inOldForm(twice).replace('</details>', '```\n</details>')}\n## Notes\n\nKeep notes.\n`;
  let updated = old;
  try { updated = upsertApplicationAnswersSection(old, withValue('Three')); } catch (error) { assert.doesNotMatch(error.message, /Keep notes/); }
  assert.ok(updated.endsWith('\n## Notes\n\nKeep notes.\n'), updated);
});

check('an indented heading that is not part of a value still ends the section', () => {
  const filesLast = formatApplicationAnswersSection(withValue('One line'));
  const valueLast = filesLast.slice(0, filesLast.indexOf('\n### Files used'));
  for (const text of [`${filesLast}\n   ## Notes\nKeep.\n`, `${filesLast}   ## Notes\nKeep.\n`, `${valueLast}\n   ## Notes\nKeep.\n`]) {
    const updated = upsertApplicationAnswersSection(text, withValue('Changed'));
    assert.ok(updated.endsWith('   ## Notes\nKeep.\n'), updated);
  }
});

check('the command saves another file next to a value with a # line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'answers-value-lines-'));
  try {
    const report = join(dir, 'report.md');
    const input = join(dir, 'answers.json');
    writeFileSync(report, '# Evaluation\n\nBody.\n');
    for (const path of ['old.pdf', 'new.pdf']) {
      writeFileSync(input, JSON.stringify(withValue(VALUES['a # line'], path)));
      const run = spawnSync(process.execPath, [join(ROOT, 'application-answers.mjs'), '--report', report, '--input', input], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '' },
      });
      assert.equal(run.status, 0, describeSpawn(run));
    }
    assert.deepEqual(read(readFileSync(report, 'utf8')).files, [{ field: 'CV', path: 'new.pdf' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
