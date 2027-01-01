import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripMarkup } from '../lib/jd-parse.mjs';

test('a > inside a quoted attribute does not end the tag early', () => {
  assert.equal(stripMarkup('<a title="1 > 0">Click</a>'), ' Click ');
  assert.equal(stripMarkup("<span data-x='a > b'>Hi</span>"), ' Hi ');
});

test('a block tag with a quoted attribute keeps its closing line break', () => {
  assert.equal(stripMarkup('<p title="a > b">Hello</p>'), ' Hello\n');
});

test('unquoted attributes and unclosed tags keep their old output', () => {
  assert.equal(stripMarkup('<a title=x>Y</a>'), ' Y ');
  assert.equal(stripMarkup('<a title="x'), '<a title="x');
});

test('script elements with a quoted > are still dropped', () => {
  assert.equal(stripMarkup('<script data-x="a>b">var x = 1;</script>ok'), ' ok');
});
