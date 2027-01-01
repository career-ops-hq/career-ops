// tests/run-failure-clipping.test.mjs: formatRunFailure() keeps both ends of an
// over-long stream (#3035).
//
// It is read only when a CI run is red. Suites here print a line per check, so
// the end holds the failure and the results line, and an early stack trace sits
// at the start. It used to keep the start alone. Every case goes through a real
// failing run(), the path CI takes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NODE, formatRunFailure, run } from './helpers.mjs';

const FRAME = ' (exit 1)\n    stdout: ';

/** Fail a child that prints `text`, and return the stdout part of the report. */
function clipped(text, maxChars) {
  const out = run(NODE, ['-e', 'process.stdout.write(process.env.TEXT); process.exitCode = 1'], { env: { ...process.env, TEXT: text } });
  assert.equal(out, null, 'the child was expected to fail');
  const report = formatRunFailure(maxChars);
  assert.ok(report.startsWith(FRAME), report.slice(0, 80));
  return report.slice(FRAME.length);
}

// formatRunFailure() indents each newline it prints by four spaces.
const marker = (dropped) => `\n        ... (${dropped} more chars elided)\n    `;

test('a stream within the cap is printed whole', () => {
  assert.equal(clipped('x'.repeat(500), 500), 'x'.repeat(500));
});

test('a longer one keeps its start and end, and says how much is missing', () => {
  const [head, tail] = ['HEAD-AN-EARLY-STACK-TRACE', 'TAIL-THE-RESULTS-LINE'];
  const text = `${head}${'x'.repeat(8000)}${tail}`;
  const cap = 1200;
  const report = clipped(text, cap);
  const dropped = Number(report.match(/\((\d+) more chars elided\)/)?.[1]);
  const [start, end] = report.split(marker(dropped));
  assert.ok(start.startsWith(head), start.slice(0, 40));
  assert.ok(end?.endsWith(tail), report.slice(-80));
  assert.equal(start.length + end.length, text.length - dropped);
  assert.ok(end.length > start.length, 'the end gets the larger share');
  // The cap counts the marker too, as written before the indent is added.
  assert.ok(start.length + end.length + `\n    ... (${dropped} more chars elided)\n`.length <= cap);
});

test('room for two characters keeps one from each end', () => {
  const text = `<${'x'.repeat(500)}>`;
  const cap = `\n    ... (${text.length} more chars elided)\n`.length + 2;
  assert.equal(clipped(text, cap), `<${marker(500)}>`);
});

test('a cap narrower than the marker is still honored', () => {
  assert.equal(clipped('abcdefghij'.repeat(20), 5), 'abcde');
});
