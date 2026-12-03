import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest } from '../lib/latex-content.mjs';

test('inline verbatim examples do not become editable resume bullets', () => {
  const tex = String.raw`\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
\verb|\resumeItem{Example only}| \verb*+100%+ \resumeItem{Built internal tools}
\end{document}`;
  const slots = buildManifest('cv.tex', tex).slots;
  assert.deepEqual(slots.map(({ text }) => text), ['Built internal tools']);
  assert.equal(tex.slice(slots[0].span.start, slots[0].span.end), 'Built internal tools');
});

test('a verbatim item example is skipped in tabularx CVs', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\verb|\item{Example only}|
\begin{itemize}
\item{Built internal tools}
\end{itemize}
\end{document}`;
  assert.deepEqual(buildManifest('cv.tex', tex).slots.map(({ text }) => text), ['Built internal tools']);
});
