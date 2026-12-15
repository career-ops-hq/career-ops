import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest } from '../lib/latex-content.mjs';

test('a commented document start does not expose preamble macro arguments as CV bullets', () => {
  const tex = String.raw`% Example: \begin{document}
\newcommand{\oldBullet}{\resumeItem{Preamble placeholder}}
\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
\resumeItem{Built internal tools}
\end{document}`;
  const bullets = buildManifest('cv.tex', tex).slots.filter(({ kind }) => kind === 'bullet');
  assert.deepEqual(bullets.map(({ text }) => text), ['Built internal tools']);
});

test('tabularx itemize skips preamble items after a commented document start', () => {
  const tex = String.raw`\usepackage{tabularx}
% Example: \begin{document}
\newcommand{\oldItem}{\item{Preamble placeholder}}
\begin{document}
\begin{itemize}
\item{Built internal tools}
\end{itemize}
\end{document}`;
  const manifest = buildManifest('cv.tex', tex);
  assert.equal(manifest.family, 'tabularx-itemize');
  const items = manifest.slots.filter(({ kind }) => kind === 'item');
  assert.deepEqual(items.map(({ text }) => text), ['Built internal tools']);
  assert.equal(tex.slice(items[0].span.start, items[0].span.end), 'Built internal tools');
});
