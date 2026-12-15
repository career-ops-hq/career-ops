import assert from 'node:assert/strict';
import { test } from 'node:test';
import { headingText, normalizePandocLine } from '../lib/cv-markdown.mjs';

test('Pandoc hard breaks consume only the unpaired trailing backslash', () => {
  for (const [count, remaining] of [[1, 0], [2, 2], [3, 2], [4, 4], [5, 4]]) {
    assert.equal(normalizePandocLine('Text' + '\\'.repeat(count)), 'Text' + '\\'.repeat(remaining));
  }
});

test('the parsed heading keeps the literal backslash before a hard break', () => {
  const heading = '## Tools ' + '\\'.repeat(3);
  assert.equal(headingText(normalizePandocLine(heading), 2), 'Tools \\');
});
