import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest } from '../lib/latex-content.mjs';

test('resume bullet macros accept whitespace before their argument', () => {
  const tex = String.raw`\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
\resumeItem {Built internal tools}
\resumeItemWithoutTitle
  {} {Maintained reports}
\resumeItemExtra {Unrelated macro}
\end{document}`;
  const bullets = buildManifest('cv.tex', tex).slots.filter(({ kind }) => kind === 'bullet');
  assert.deepEqual(bullets.map(({ text }) => text), ['Built internal tools', 'Maintained reports']);
  for (const { text, span } of bullets) assert.equal(tex.slice(span.start, span.end), text);
});
