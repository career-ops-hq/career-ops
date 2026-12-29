import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPatches, buildManifest } from '../lib/latex-content.mjs';

test('replacing labeled item text preserves the optional labels', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
\item[Project lead] Built internal tools
\item[Review {QA]}] {Maintained reports}
\item[Label only]
\end{itemize}
\end{document}`;
  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), ['Built internal tools', 'Maintained reports']);
  const patched = applyPatches(tex, slots.map(({ id }) => ({ id, text: 'Updated content' })), slots);
  assert.equal(patched, tex.replace('Built internal tools', 'Updated content').replace('Maintained reports', 'Updated content'));
});
