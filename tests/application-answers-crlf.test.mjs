// tests/application-answers-crlf.test.mjs: saving the answers into a CRLF
// report must keep every line CRLF, not turn the report into LF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertApplicationAnswersSection } from '../application-answers.mjs';

const snapshot = { date: '2026-01-01', state: 'filled', freeText: [{ question: 'Why?', answer: 'Because' }] };
const noBareLf = (text) => !/[^\r]\n/.test(text) && !text.startsWith('\n');

test('a CRLF report with an existing section stays CRLF', () => {
  const report = ['# Report', '', '## A) Summary', 'foo', '', '## Application Answers', '', 'old', '', '## Z) Next', 'bar', ''].join('\r\n');
  const out = upsertApplicationAnswersSection(report, snapshot);
  assert.ok(out.includes('Because'));
  assert.ok(!out.includes('old'));
  assert.ok(noBareLf(out), 'every line must still end in CRLF');
  assert.ok(!out.includes('\r\r'));
});

test('a CRLF report without a section gets the section appended as CRLF', () => {
  const report = ['# Report', '', 'foo', ''].join('\r\n');
  const out = upsertApplicationAnswersSection(report, snapshot);
  assert.ok(out.includes('## Application Answers'));
  assert.ok(noBareLf(out));
});

test('an LF report stays LF', () => {
  const out = upsertApplicationAnswersSection('# Report\n\nfoo\n', snapshot);
  assert.ok(!out.includes('\r'));
});
