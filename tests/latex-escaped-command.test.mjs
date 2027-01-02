import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest } from '../lib/latex-content.mjs';

test('a line break does not start a resume macro at its second backslash', () => {
  const tex = String.raw`\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
Example\\resumeItem{Reference text}
Next line\\\resumeItem{Built internal tools}
\end{document}`;

  const slots = buildManifest('cv.tex', tex).slots;
  assert.deepEqual(slots.map(({ text }) => text), ['Built internal tools']);
  assert.equal(tex.slice(slots[0].span.start, slots[0].span.end), 'Built internal tools');
});

test('a line break does not start an item at its second backslash', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
\item{Built internal tools}
\end{itemize}
Example\\item{Reference text}
\end{document}`;

  assert.deepEqual(buildManifest('cv.tex', tex).slots.map(({ text }) => text), ['Built internal tools']);
});
