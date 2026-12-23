import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest, detectFamily } from '../lib/latex-content.mjs';

const body = String.raw`
\begin{document}
\begin{itemize}
\item{Built internal tools}
\end{itemize}
\end{document}`;

test('tabularx detection accepts package options and comma-separated packages', () => {
  for (const preamble of [
    String.raw`\usepackage[infoshow]{tabularx}`,
    String.raw`\usepackage {array, tabularx}`,
  ]) {
    const manifest = buildManifest('cv.tex', preamble + body);
    assert.equal(manifest.family, 'tabularx-itemize');
    assert.deepEqual(manifest.slots.map(({ text }) => text), ['Built internal tools']);
  }
});

test('a different package name containing tabularx does not select the family', () => {
  assert.equal(detectFamily(String.raw`\usepackage{xltabularx}` + body), null);
});
