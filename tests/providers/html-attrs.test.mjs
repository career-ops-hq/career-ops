import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { attrsOf } from '../../providers/_html-attrs.mjs';

describe('attrsOf', () => {
  it('parses double-quoted attributes from an HTML tag', () => {
    assert.deepEqual(attrsOf('<link rel="alternate" href="/a">'), {
      rel: 'alternate',
      href: '/a',
    });
  });

  it('lowercases attribute names', () => {
    assert.deepEqual(attrsOf('<link REL="alternate" Href="/a">'), {
      rel: 'alternate',
      href: '/a',
    });
  });

  it('supports single-quoted attribute values', () => {
    assert.deepEqual(attrsOf("<link rel='alternate' href='/a'>"), {
      rel: 'alternate',
      href: '/a',
    });
  });

  it('does not re-scan quoted values as sibling attributes', () => {
    const tag = `<link data=" rel='alternate' href='.../WRONG'" rel="self" href="REAL"/>`;
    const attrs = attrsOf(tag);
    assert.equal(attrs.rel, 'self');
    assert.equal(attrs.href, 'REAL');
    assert.equal(attrs.data, " rel='alternate' href='.../WRONG'");
  });
});
