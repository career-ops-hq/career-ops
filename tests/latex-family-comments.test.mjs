import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildManifest, detectFamily } from '../lib/latex-content.mjs';

test('commented résumé macros do not change the family or slots of a tabularx CV', () => {
  const source = readFileSync(new URL('../examples/latex-tex/tabularx-itemize.tex', import.meta.url), 'utf8');
  const oldTemplate = String.raw`% \resumeSubheading{Old employer}
% \resumeItem{Old bullet}` + '\n';
  const original = buildManifest('cv.tex', source);
  const actual = buildManifest('cv.tex', oldTemplate + source);
  assert.equal(actual.family, 'tabularx-itemize');
  assert.ok(actual.slots.length > 0);
  assert.deepEqual(actual.slots.map(({ text }) => text), original.slots.map(({ text }) => text));
});

test('commented environments do not make an unsupported file appear supported', () => {
  assert.equal(detectFamily(String.raw`% \begin{tabularx}
% \begin{itemize}`), null);
});

test('an escaped percent does not hide live LaTeX after it', () => {
  assert.equal(detectFamily(String.raw`25\% \resumeSubheading{Acme} \resumeItem{Built tools}`),
    'resumeSubheading');
});

test('a percent inside a \\verb argument does not hide live LaTeX after it', () => {
  assert.equal(detectFamily(String.raw`\verb|50%| \resumeSubheading{Acme} \resumeItem{Built tools}`),
    'resumeSubheading');
  assert.equal(detectFamily(String.raw`\verb*+a%b+ \resumeSubheading{Acme} \resumeItem{Built tools}`),
    'resumeSubheading');
});
