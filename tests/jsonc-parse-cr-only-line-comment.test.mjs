// A JSONC file with old-Mac (lone \r) line endings: JSON.parse counts \r as
// whitespace and a line break, and a // comment ends at any line terminator,
// so the rest of the file must not be swallowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonc, stripJsoncSyntax } from '../jsonc-parse.mjs';

test('a // comment ends at a lone CR line ending', () => {
  assert.deepEqual(parseJsonc('{\r// note\r"a": 1\r}'), { a: 1 });
});

test('a // comment before a value does not swallow the rest of the file', () => {
  assert.equal(stripJsoncSyntax('// note\r{"a":1}'), '\r{"a":1}');
});

test('CRLF line endings still end a // comment', () => {
  assert.deepEqual(parseJsonc('{\r\n// note\r\n"a": 1,\r\n"b": 2 // trailing\r\n}'), { a: 1, b: 2 });
});

test('a // inside a string is still content on CR line endings', () => {
  assert.deepEqual(parseJsonc('{"url": "https://example.com"}\r'), { url: 'https://example.com' });
});
