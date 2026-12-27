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
  it('reads a long run of letters with no value in linear time', () => {
    const start = Date.now();
    const attrs = attrsOf(`<link ${'a'.repeat(100000)} rel="self" href="REAL"/>`);
    assert.equal(attrs.rel, 'self');
    assert.equal(attrs.href, 'REAL');
    assert.ok(Date.now() - start < 500, 'attrsOf should not rescan the run at every position');
  });

  it('skips names that have no value and keeps reading', () => {
    assert.deepEqual(attrsOf('<link async defer rel="self" -x 1y href="/a" data-k='), {
      rel: 'self',
      href: '/a',
    });
  });

  it('ignores an unterminated quoted value', () => {
    assert.deepEqual(attrsOf(`<link rel="self" href="/a`), { rel: 'self' });
  });
});
