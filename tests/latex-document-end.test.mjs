import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest } from '../lib/latex-content.mjs';

test('LaTeX manifests exclude content after the active document end', () => {
  const tex = String.raw`\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
% Example: \end{document}
\verb|\end{document}|
\resumeItem{Built internal tools}
\end{document}
\resumeItem{Archived draft bullet}`;
  const manifest = buildManifest('cv.tex', tex);
  assert.deepEqual(manifest.slots.map(({ text }) => text), ['Built internal tools']);
});

test('tabularx manifests exclude items after the document end', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
\item{Built internal tools}
\end{itemize}
\end{document}
\item{Archived draft item}`;
  const manifest = buildManifest('cv.tex', tex);
  assert.deepEqual(manifest.slots.map(({ text }) => text), ['Built internal tools']);
});
