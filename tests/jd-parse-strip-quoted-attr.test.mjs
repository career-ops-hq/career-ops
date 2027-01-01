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

test('an apostrophe in an unquoted attribute does not open a quote', () => {
  assert.equal(stripMarkup("<img alt=don't><p>Don't stop</p>"), "  Don't stop\n");
});

test('quotes inside an HTML comment do not swallow the text after it', () => {
  const out = stripMarkup('<!-- example: x=" -->Keep this "<b>visible</b>');
  assert.ok(out.includes('Keep this'), JSON.stringify(out));
  assert.ok(out.includes('visible'), JSON.stringify(out));
  assert.equal(stripMarkup('<!-- note: x=" -->Keep this'), ' Keep this');
});

test('a run of unclosed HTML comments stays bounded and fast', () => {
  const blocks = 40000;
  const src = '<!-- x >'.repeat(blocks);
  const started = Date.now();
  const out = stripMarkup(src);
  const elapsed = Date.now() - started;
  assert.equal(out, ' '.repeat(blocks));
  assert.ok(elapsed < 3000, 'stripMarkup took ' + elapsed + ' ms on ' + src.length + ' bytes');
});

test('empty <!--> and <!---> comments end at their own > and keep the text after', () => {
  for (const open of ['<!-->', '<!--->']) {
    const out = stripMarkup(open + 'Keep this<!-- c --> end');
    assert.ok(out.includes('Keep this'), open + ' ' + JSON.stringify(out));
    assert.ok(out.includes('end'), open + ' ' + JSON.stringify(out));
    assert.equal(stripMarkup(open + 'Keep this'), ' Keep this');
  }
});
