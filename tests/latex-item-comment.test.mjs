import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPatches, buildManifest } from '../lib/latex-content.mjs';

test('rewriting an unbraced item preserves inline comments and line endings', () => {
  const tex = [
    '\\usepackage{tabularx}',
    '\\begin{document}',
    '\\begin{itemize}',
    '\\item Handled 100\\% of requests  % Keep this note',
    '\\item Used \\verb|%| in reports  % Keep this too',
    '\\end{itemize}',
    '\\end{document}',
  ].join('\r\n');
  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), ['Handled 100\\% of requests', 'Used \\verb|%| in reports']);
  const patched = applyPatches(tex, slots.map(({ id }) => ({ id, text: 'Updated content' })), slots);
  assert.equal(patched, tex.replace('Handled 100\\% of requests', 'Updated content').replace('Used \\verb|%| in reports', 'Updated content'));
});
