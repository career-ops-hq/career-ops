// Regression tests for providers/_html-attrs.mjs: HTML allows unquoted values
// (<a href=/jobs/123>), which the tokenizer used to skip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attrsOf } from '../providers/_html-attrs.mjs';

test('reads unquoted attribute values', () => {
  assert.deepEqual(attrsOf('<a class=job href=/jobs/123 data-id=42>'), {
    class: 'job',
    href: '/jobs/123',
    'data-id': '42',
  });
});

test('allows whitespace around = with an unquoted value', () => {
  assert.deepEqual(attrsOf('<link rel = alternate href = /a>'), {
    rel: 'alternate',
    href: '/a',
  });
});

test('mixes quoted and unquoted values in one tag', () => {
  assert.deepEqual(attrsOf('<a href="/quoted" title=plain rel=noopener>'), {
    href: '/quoted',
    title: 'plain',
    rel: 'noopener',
  });
});

test('an unquoted value stops before a closing slash and leaves later attributes intact', () => {
  assert.deepEqual(attrsOf('<link rel=alternate href=/feed.xml type=application/rss+xml/>'), {
    rel: 'alternate',
    href: '/feed.xml',
    type: 'application/rss+xml/',
  });
});
