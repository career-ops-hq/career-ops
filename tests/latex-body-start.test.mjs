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
