import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJsonc, stripJsoncSyntax } from '../jsonc-parse.mjs';

test('block comments keep their line breaks', () => {
  const source = [
    '{',
    '  /* a comment',
    '     that spans lines */',
    '  "a": 1,',
    '  "b": 2',
    '}',
  ].join('\n');

  const stripped = stripJsoncSyntax(source);
  assert.equal(stripped.split('\n').length, source.split('\n').length);
  assert.deepEqual(parseJsonc(source), { a: 1, b: 2 });
});

test('a parse error keeps its line number after a block comment', () => {
  const source = [
    '{',
    '  /* a comment',
    '     that spans lines */',
    '  "a": 1',
    '  "b": 2',
    '}',
  ].join('\n');

  assert.throws(
    () => parseJsonc(source),
    (err) => /line 5/.test(err.message),
  );
});

test('a parse error keeps its line number after a block comment with lone \\r line breaks', () => {
  const source = '{\r/* first\rsecond */\r"a":1\r"b":2\r}';

  assert.throws(
    () => parseJsonc(source),
    (err) => /line 5/.test(err.message),
  );
});

test('a parse error keeps its line number after a block comment with \\r\\n line breaks', () => {
  const source = [
    '{',
    '  /* a comment',
    '     that spans lines */',
    '  "a": 1',
    '  "b": 2',
    '}',
  ].join('\r\n');

  assert.throws(
    () => parseJsonc(source),
    (err) => /line 5/.test(err.message),
  );
});

test('a block comment between two values separates them like whitespace', () => {
  // `[1/*x*/2]` is two numbers with no comma: JSON.parse must reject it, not read `12`.
  assert.throws(() => parseJsonc('[1/*x*/2]'), SyntaxError);
  assert.throws(() => parseJsonc('{"a": tru/**/e}'), SyntaxError);
  assert.deepEqual(parseJsonc('{"a": /* note */ 1, "b": [1, /**/ 2]}'), { a: 1, b: [1, 2] });
});
