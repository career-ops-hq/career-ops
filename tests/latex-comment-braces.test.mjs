import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest, findMatchingBrace } from '../lib/latex-content.mjs';

test('an unmatched brace in a LaTeX comment does not truncate an editable bullet', () => {
  const tex = String.raw`\begin{document}
\resumeSubheading{Acme}{2026}{Engineer}{Remote}
\resumeItem{Built tools % old draft }
and maintained services}
\resumeItem{Wrote tests}
\end{document}`;
  const bullets = buildManifest('cv.tex', tex).slots.filter((slot) => slot.kind === 'bullet');
  assert.equal(bullets.length, 2);
  assert.equal(tex.slice(bullets[0].span.start, bullets[0].span.end),
    'Built tools % old draft }\nand maintained services');
  assert.equal(bullets[1].text, 'Wrote tests');
});

test('an escaped percent still leaves subsequent braces active', () => {
  const tex = String.raw`{Improved throughput 25\% {in production}}`;
  assert.equal(findMatchingBrace(tex, 0), tex.length - 1);
});
