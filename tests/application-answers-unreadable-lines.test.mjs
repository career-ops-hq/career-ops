// tests/application-answers-unreadable-lines.test.mjs
//
// A report can hold a line under its saved answers that the reader cannot read:
// a note, or a question that lost its number. A save used to rewrite the section
// without that line, and in a section without a version line without the old
// answers too, and said it had worked.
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
  freeText: [{ question: 'One?', answer: 'one' }, { question: 'Two?', answer: 'two' }],
  fieldValues: [{ question: 'City', answer: 'Oslo' }],
};
const OTHER = { date: '2026-01-02', freeText: [{ question: 'New?', answer: 'new' }] };
const sealed = (answers) => upsertApplicationAnswersSection('# Report\n', answers);
const unsealed = (answers) => `# Report\n\n${formatApplicationAnswersSection(answers)}`;

const EDITS = {
  'a note under an answer': [(text) => text.replace('> one\n', '> one\n\nmy own note\n'), '1 unreadable entry: my own note'],
  'a note under a form value': [(text) => text.replace('**City:** Oslo', '**City:** Oslo\nmy own note'), '1 unreadable entry: my own note'],
  'a question without its number': [(text) => text.replace('1. **One?**', '**One?**'), '2 unreadable entries: **One?** | > one'],
  'a blank question whose answer has no `>`': [
    (text) => text.replace('2. **Two?**\n\n> two', '2. ****\n\ntwo'), '1 unreadable entry: two',
  ],
};

function refuses(report, answers, line) {
  assert.throws(() => upsertApplicationAnswersSection(report, answers), (error) => {
    assert.ok(error.message.endsWith(`has ${line}`), error.message);
    return true;
  });
}

for (const [name, [edit, line]] of Object.entries(EDITS)) {
  for (const [kind, build] of Object.entries({ 'without a version line': unsealed, 'with a version line': sealed })) {
    for (const state of ['filled', 'submitted']) {
      const report = build({ ...ANSWERS, state });
      const edited = edit(report);

      test(`${name}, ${state} section ${kind}: a save of other answers is refused`, () => {
        assert.notEqual(edited, report);
        for (const next of [OTHER, { ...OTHER, state: 'filled' }, { ...OTHER, state: 'submitted' }]) refuses(edited, next, line);
      });

      test(`${name}, ${state} section ${kind}: the same answers in the other state are refused`, () => {
        refuses(edited, { ...ANSWERS, state: state === 'filled' ? 'submitted' : 'filled' }, line);
      });
    }
  }
}

test('a note in a submitted section without a version line is not dropped by the same answers', () => {
  const edited = EDITS['a note under an answer'][0](unsealed({ ...ANSWERS, state: 'submitted' }));
  refuses(edited, ANSWERS, '1 unreadable entry: my own note');
  refuses(edited, { ...ANSWERS, state: 'submitted' }, '1 unreadable entry: my own note');
});

test('the same answers in the same state still leave a sealed section with a note as it is', () => {
  for (const state of ['filled', 'submitted']) {
    const edited = EDITS['a note under an answer'][0](sealed({ ...ANSWERS, state }));
    assert.equal(upsertApplicationAnswersSection(edited, { ...ANSWERS, state }), edited);
  }
});

// Until 2026-12-07 the script wrote the further lines of a form value without an indent.
const ADDRESS = { ...ANSWERS, fieldValues: [{ question: 'Address', answer: '1 Main St\nUnit 4' }] };
const oldForm = (answers) => unsealed(answers).replaceAll('\n\t', '\n');
const oldAddress = oldForm(ADDRESS);

for (const [name, value] of Object.entries({
  'two lines': '1 Main St\nUnit 4',
  'an indented list': '- Built a tool\n    - in Node\n\t- in Go\n- Ran a team',
  'an open code block': 'Code:\n```\nx',
  'a line like a group heading': 'One\n### Files used\ntwo',
})) {
  test(`an older filled form whose value has ${name} can still be marked submitted`, () => {
    const answers = { ...ANSWERS, fieldValues: [{ question: 'Work', answer: value }] };
    const old = oldForm(answers);
    assert.throws(() => parseApplicationAnswersSection(old, { strict: true }), /unreadable/);
    const saved = upsertApplicationAnswersSection(old, { ...answers, state: 'submitted' });
    const current = parseApplicationAnswersSection(saved, { strict: true });
    assert.deepEqual([current.state, current.freeText, current.fieldValues], ['submitted', answers.freeText, answers.fieldValues]);
    assert.deepEqual(parseApplicationAnswersHistory(saved), []);
  });
}

test('such a form that was submitted is refused, because the history would hold only a part of it', () => {
  const old = oldForm({ ...ADDRESS, state: 'submitted' });
  for (const state of ['filled', 'submitted']) refuses(old, { ...ADDRESS, state }, '1 unreadable entry: Unit 4');
});

for (const [name, mark] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['a lone CR', '\r']]) {
  const city = `Oslo${mark}Bergen`;
  const answers = { ...ANSWERS, fieldValues: [{ question: 'City', answer: city }, { question: 'Work', answer: '- One\n    - Two' }] };

  test(`a sealed filled form whose value holds ${name} can still be marked submitted, and loses nothing`, () => {
    const saved = upsertApplicationAnswersSection(sealed(answers), { ...answers, state: 'submitted' });
    assert.match(saved, /^\*\*State:\*\* submitted$/m);
    assert.ok(saved.includes(`1. **City:** ${city}\n2. **Work:** - One\n\t    - Two\n`), saved);
  });

  test(`such a form sealed with the older indent of three spaces can be marked submitted too, with ${name}`, () => {
    const old = sealed(answers).replaceAll('\n\t', '\n   ');
    assert.notEqual(old, sealed(answers));
    const saved = upsertApplicationAnswersSection(old, { ...answers, state: 'submitted' });
    assert.ok(saved.includes(`1. **City:** ${city}\n2. **Work:** - One\n\t    - Two\n`), saved);
  });

  test(`a save that leaves out a value with ${name} keeps it in the history`, () => {
    const saved = upsertApplicationAnswersSection(sealed(answers), { ...answers, state: 'submitted', fieldValues: answers.fieldValues.slice(1) });
    assert.deepEqual(parseApplicationAnswersHistory(saved).map((entry) => entry.fieldValues), [answers.fieldValues]);
  });

  test(`an answer edited by hand next to a value with ${name} is archived with that value`, () => {
    const freeText = [{ question: 'One?', answer: 'edited' }, ANSWERS.freeText[1]];
    const edited = sealed(answers).replace('> one\n', '> edited\n');
    assert.equal(upsertApplicationAnswersSection(edited, { ...answers, freeText }), edited);
    const [archived] = parseApplicationAnswersHistory(upsertApplicationAnswersSection(edited, OTHER));
    assert.deepEqual([archived.freeText, archived.fieldValues], [freeText, answers.fieldValues]);
  });
}

test('a changed value in such a form is refused, and saved with its history once the line is indented', () => {
  const next = { ...ADDRESS, fieldValues: [{ question: 'Address', answer: '1 Main St\nUnit 5' }] };
  refuses(oldAddress, next, '1 unreadable entry: Unit 4');
  const saved = upsertApplicationAnswersSection(oldAddress.replace('\nUnit 4', '\n   Unit 4'), next);
  assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true }).fieldValues, next.fieldValues);
  assert.deepEqual(parseApplicationAnswersHistory(saved).map((entry) => entry.fieldValues), [ADDRESS.fieldValues]);
});

test('a placeholder without answer groups is still replaced', () => {
  const saved = upsertApplicationAnswersSection('# Report\n\n## Application Answers\n\nnot filled yet\n', OTHER);
  assert.deepEqual(parseApplicationAnswersSection(saved, { strict: true }).freeText, OTHER.freeText);
  assert.ok(!saved.includes('not filled yet'));
});

test('the command says which line it is and leaves the report as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'answers-unreadable-lines-'));
  try {
    const file = join(dir, 'report.md');
    const input = join(dir, 'answers.json');
    const edited = EDITS['a note under an answer'][0](unsealed(ANSWERS)).replace(/\n/g, '\r\n');
    writeFileSync(file, edited);
    writeFileSync(input, JSON.stringify(OTHER));
    const run = spawnSync(process.execPath, [join(ROOT, 'application-answers.mjs'), '--report', file, '--input', input], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '' },
    });
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /1 unreadable entry: my own note/);
    assert.equal(run.stdout, '');
    assert.equal(readFileSync(file, 'utf8'), edited);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
