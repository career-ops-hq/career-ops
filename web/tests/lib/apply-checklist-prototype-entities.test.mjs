// decodeEntities() looked named entities up with NAMED_ENTITIES[key],
// so &constructor; resolved the Object constructor and printed its
// function source instead of staying as written. Unknown names must
// stay literal; the known entities beside them still decode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pasteCopyFields } from '../../src/lib/apply-checklist.mjs';

test('prototype-named entities stay literal when decoding an HTML resume', () => {
  const html = '<h2>Education</h2><p>&constructor; &CONSTRUCTOR;</p>';
  const out = pasteCopyFields(html, '');
  assert.equal(out.education, '&constructor; &CONSTRUCTOR;');
});

test('named entities beside a prototype name still decode', () => {
  const html = '<h2>Education</h2><p>&amp; &lt; &gt; &constructor;</p>';
  const out = pasteCopyFields(html, '');
  assert.equal(out.education, '& < > &constructor;');
});
