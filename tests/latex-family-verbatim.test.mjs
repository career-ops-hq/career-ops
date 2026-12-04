import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest, detectFamily } from '../lib/latex-content.mjs';

test('a literal resume heading cannot override the tabularx family', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\verb|\resumeSubheading{Example}|
\begin{itemize}
\item{Built internal tools}
\end{itemize}
\end{document}`;
  const manifest = buildManifest('cv.tex', tex);
  assert.equal(manifest.family, 'tabularx-itemize');
  assert.deepEqual(manifest.slots.map(({ text }) => text), ['Built internal tools']);
});

test('inline examples alone cannot make an unsupported layout look supported', () => {
  assert.equal(detectFamily(String.raw`\verb*|\resumeSubheading{} \resumeItem{}|`), null);
});

test('inline verbatim cannot join surrounding text into resume macros', () => {
  const tex = String.raw`\newcommand{\resume}{}
\begin{document}
\resume\verb|x|Subheading{}
\resume\verb|y|Item{}
\end{document}`;
  assert.equal(detectFamily(tex), null);
});
