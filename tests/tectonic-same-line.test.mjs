import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { compileLatexFile } from '../generate-latex.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'generator-regression-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'cv-facts.json'), '{}');
  writeFileSync(join(root, 'cv.md'), 'Managed 4 engineers.\n\n## Projects\n### Pantry Jar\n<!-- visibility: ask -->\n- Tracks 3 sensors\n### Hidden Project\n<!-- visibility: hidden -->\n- Private work\n');
  return root;
}
const doc = (defs, body) => String.raw`\documentclass{article}` + '\n' + defs + '\n' + String.raw`\begin{document}` + body + String.raw`\end{document}`;

test('Tectonic snapshot preserves commands following pdfTeX-only primitives', async t => {
  const root = fixture(t), original = childProcess.execFileSync;
  let snapshot;
  childProcess.execFileSync = (bin, args) => {
    if (args.includes('--version')) return Buffer.from('tectonic synthetic');
    const input = args.at(-1);
    snapshot = readFileSync(input, 'utf8');
    writeFileSync(join(root, basename(input, '.tex') + '.pdf'), '%PDF synthetic');
    return Buffer.alloc(0);
  };
  syncBuiltinESMExports();
  try {
    for (const primitive of [String.raw`\pdfgentounicode=1`, String.raw`\input{glyphtounicode}`]) {
      const content = doc(primitive + String.raw`\newcommand{\candidate}{Managed 4 engineers.}`, String.raw`\candidate`);
      writeFileSync(join(root, 'cv.tex'), content);
      const report = await compileLatexFile(join(root, 'cv.tex'), content, join(root, 'cv.pdf'), true);
      assert.equal(report.compiled, true, JSON.stringify(report));
      assert.ok(snapshot.includes(String.raw`\newcommand{\candidate}{Managed 4 engineers.}`), snapshot);
      assert.ok(!snapshot.includes(primitive));
    }
  } finally { childProcess.execFileSync = original; syncBuiltinESMExports(); }
});
