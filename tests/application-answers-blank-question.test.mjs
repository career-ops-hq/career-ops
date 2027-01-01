// tests/application-answers-blank-question.test.mjs
//
// Somebody edits a report by hand and leaves a question's text empty. Its answer
// used to be read as part of the next question's answer, or not at all when it
// was the last one, and the strict read said nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import {
  formatApplicationAnswersSection,
  parseApplicationAnswersHistory,
  parseApplicationAnswersSection,
  upsertApplicationAnswersSection,
} from '../application-answers.mjs';

const ANSWERS = {
  date: '2026-01-01',
  freeText: [
    { question: 'One?', answer: 'one\n\nmore' },
    { question: 'Two?', answer: 'two' },
    { question: 'Three?', answer: 'three' },
  ],
};
const NEXT = { date: '2026-01-02', freeText: [{ question: 'Two?', answer: 'changed' }] };
const REPORTS = {
  'a versioned section': upsertApplicationAnswersSection('# Report\n', ANSWERS),
  'a section without a version line': `# Report\n\n${formatApplicationAnswersSection(ANSWERS)}`,
};

for (const [kind, report] of Object.entries(REPORTS)) {
  for (const [index, { question }] of ANSWERS.freeText.entries()) {
    for (const blank of ['', ' ']) {
      const edited = report.replace(`**${question}**`, `**${blank}**`);
      const name = `${kind}, ${question} replaced by ${JSON.stringify(blank)}`;
      const withQuestion = (text) => ANSWERS.freeText.map((entry, i) => (i === index ? { ...entry, question: text } : entry));

      test(`${name}: every answer stays with its own question`, () => {
        assert.notEqual(edited, report);
        assert.deepEqual(parseApplicationAnswersSection(edited).freeText, withQuestion(''));
      });

      test(`${name}: the strict read refuses and names the line`, () => {
        assert.throws(() => parseApplicationAnswersSection(edited, { strict: true }), (error) => {
          assert.ok(error.message.endsWith(`has 1 unreadable entry: ${index + 1}. **${blank}**`), error.message);
          return true;
        });
      });

      test(`${name}: a save archives each answer on its own`, () => {
        const saved = upsertApplicationAnswersSection(edited, NEXT);
        assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true }).freeText, NEXT.freeText);
        const [prior, ...older] = parseApplicationAnswersHistory(saved);
        assert.deepEqual(prior.freeText, withQuestion(`Answer ${index + 1}`));
        assert.deepEqual(older, []);
      });

      test(`${name}: saving the original answers again puts the question back`, () => {
        const saved = upsertApplicationAnswersSection(edited, ANSWERS);
        assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true }).freeText, ANSWERS.freeText);
      });
    }
  }
}

for (const state of ['filled', 'submitted']) {
  test(`a blanked \`Answer 2\` is written again by a save of the same ${state} answers, and the first date is kept`, () => {
    const answers = { ...ANSWERS, state, freeText: [ANSWERS.freeText[0], { answer: 'two' }] };
    const named = [ANSWERS.freeText[0], { question: 'Answer 2', answer: 'two' }];
    const edited = upsertApplicationAnswersSection('# Report\n', answers).replace('**Answer 2**', '** **');
    assert.match(edited, /^2\. \*\* \*\*$/m);
    for (const again of [{ ...answers, date: '2026-03-01' }, { freeText: answers.freeText, date: '2026-03-01' }]) {
      const saved = upsertApplicationAnswersSection(edited, again);
      const current = parseApplicationAnswersSection(saved, { strict: true });
      assert.deepEqual([current.date, current.state, current.freeText], ['2026-03-01', state, named]);
      const history = parseApplicationAnswersHistory(saved);
      assert.deepEqual(history.map((entry) => [entry.date, entry.state, entry.freeText]), [[ANSWERS.date, state, named]]);
    }
  });
}

test('a note next to a blanked `Answer 2` is refused, not dropped, by a save of the same answers', () => {
  const answers = { ...ANSWERS, state: 'submitted', freeText: [ANSWERS.freeText[0], { answer: 'two' }] };
  for (const report of [upsertApplicationAnswersSection('# Report\n', answers), `# Report\n\n${formatApplicationAnswersSection(answers)}`]) {
    const edited = report.replace('**Answer 2**', '** **').replace('> two', '> two\nmy own note');
    assert.match(edited, /^2\. \*\* \*\*\n\n> two\nmy own note$/m);
    assert.throws(() => upsertApplicationAnswersSection(edited, answers), /1 unreadable entry: my own note$/);
  }
});

test('a blank question next to an unreadable line is refused in a filled section without a version line too', () => {
  const blanked = REPORTS['a section without a version line'].replace('**One?**', '** **');
  for (const [edited, line] of [
    [blanked.replace('> two', '> two\nmy own note'), 'my own note'],
    [blanked.replace('3. **Three?**', '**Three?**'), '**Three?**'],
  ]) {
    for (const answers of [NEXT, ANSWERS, { ...NEXT, state: 'filled' }, { ...NEXT, state: 'submitted' }]) {
      assert.throws(() => upsertApplicationAnswersSection(edited, answers), (error) => {
        assert.ok(error.message.endsWith(`has 1 unreadable entry: ${line}`), error.message);
        return true;
      });
    }
  }
});

test('a blank question with no answer is nothing to refuse or keep', () => {
  for (const rest of ['', '\n\n>', '\n\n> Not recorded.']) {
    const edited = REPORTS['a versioned section'].replace('1. **One?**\n\n> one\n> \n> more', `1. ** **${rest}`);
    assert.notEqual(edited, REPORTS['a versioned section']);
    assert.deepEqual(parseApplicationAnswersSection(edited, { strict: true }).freeText, ANSWERS.freeText.slice(1));
  }
});

test('the strict read names a blank question together with other unreadable lines', () => {
  const edited = REPORTS['a versioned section'].replace('**One?**', '** **').replace('3. **Three?**', '**Three?**');
  assert.throws(() => parseApplicationAnswersSection(edited, { strict: true }), /2 unreadable entries: 1\. \*\* \*\* \| \*\*Three\?\*\*$/);
  assert.throws(() => upsertApplicationAnswersSection(edited, NEXT), /1 unreadable entry: \*\*Three\?\*\*$/);
});

test('the command refuses to read a blank question with --strict and changes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'answers-blank-question-'));
  try {
    const file = join(dir, 'report.md');
    const edited = REPORTS['a versioned section'].replace('**Two?**', '** **');
    writeFileSync(file, edited);
    const run = spawnSync(process.execPath, [join(ROOT, 'application-answers.mjs'), '--report', file, '--read', '--strict'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '' },
    });
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /1 unreadable entry: 2\. \*\* \*\*/);
    assert.equal(run.stdout, '');
    assert.equal(readFileSync(file, 'utf8'), edited);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
