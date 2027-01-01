import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cellText } from '../../providers/_cell-text.mjs';

describe('cellText', () => {
  it('turns tags into spaces', () => {
    assert.equal(cellText('<td><a href="/job/1">Data</a><br>Engineer</td>'), 'Data Engineer');
  });

  it('decodes HTML entities', () => {
    assert.equal(cellText('Sales &amp; Marketing'), 'Sales & Marketing');
  });

  it('collapses several spaces and line breaks into one space', () => {
    assert.equal(cellText('  Austin,   TX\n\n  (Remote)\t '), 'Austin, TX (Remote)');
  });

  it('returns an empty string for empty or tag-only input', () => {
    assert.equal(cellText(''), '');
    assert.equal(cellText('<span></span>'), '');
  });
});
