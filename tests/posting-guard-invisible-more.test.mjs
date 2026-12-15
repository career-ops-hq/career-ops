// tests/posting-guard-invisible-more.test.mjs: invisible characters the guard
// left in the cleaned posting, and joiners that are spelling, not tampering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard } from '../posting-guard.mjs';

test('invisible fillers, deprecated format controls and annotation marks are removed and counted', () => {
  const codes = [0x180E, 0x034F, 0x115F, 0x1160, 0x3164, 0xFFA0, 0x17B4, 0x17B5, 0x2800, 0x061C, 0x2065,
    0x206A, 0x206F, 0xFFF9, 0xFFFB, 0x1D173, 0xE0100, 0xE01EF];
  for (const code of codes) {
    const ch = String.fromCodePoint(code);
    const { clean, findings } = guard(`Senior ${ch}${ch}Engineer`, 'text');
    assert.equal(clean, 'Senior Engineer', `U+${code.toString(16)} stayed in the text`);
    const counts = findings.invisible.counts;
    assert.equal(counts.zero_width + counts.bidi + counts.format, 2, `U+${code.toString(16)} was not counted`);
  }
});

test('a filler inside a Latin word is a tampering signal', () => {
  const { findings } = guard('Engi\u3164neer', 'text');
  assert.equal(findings.invisible.tampering.length, 1);
});

test('emoji selectors stay', () => {
  const { clean } = guard('We \u2764\uFE0F remote work', 'text');
  assert.ok(clean.includes('\uFE0F'));
});

test('a ZWNJ or ZWJ inside an Arabic-script or Indic word is not a tampering signal', () => {
  for (const text of ['می\u200Cخواهم کار کنم', 'क्\u200Dष और क्\u200Cया']) {
    assert.equal(guard(text, 'text').findings.invisible.tampering.length, 0, text);
  }
});

test('a ZWNJ or ZWJ inside a Latin word still is one', () => {
  assert.equal(guard('Hel\u200Clo wor\u200Dld', 'text').findings.invisible.tampering.length, 2);
});

test('every zero-width gap between letters is counted, and spelling joiners stay exempt', () => {
  const { findings } = guard('A\u200DB\u200DC', 'text');
  const hits = findings.invisible.tampering.filter((t) => t.kind === 'zero-width inside a word');
  assert.equal(hits.length, 2, 'adjacent gaps sharing a letter should each be flagged');

  const boundary = guard('\u0645\u200CA', 'text');
  assert.equal(boundary.findings.invisible.tampering.filter((t) => t.kind === 'zero-width inside a word').length, 1,
    'a joiner touching a Latin letter is tampering, not spelling');
});
