import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { runLatexFactGate, parseLatexArgs } from '../generate-latex.mjs';
import { parseCoverArgs } from '../generate-cover-letter.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'generator-regression-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'cv-facts.json'), '{}');
  writeFileSync(join(root, 'cv.md'), 'Managed 4 engineers.\n\n## Projects\n### Pantry Jar\n<!-- visibility: ask -->\n- Tracks 3 sensors\n### Hidden Project\n<!-- visibility: hidden -->\n- Private work\n');
  return root;
}
const doc = (defs, body) => String.raw`\documentclass{article}` + '\n' + defs + '\n' + String.raw`\begin{document}` + body + String.raw`\end{document}`;

test('per-document approval reaches LaTeX and both argument parsers', async t => {
  const root = fixture(t), content = doc('', 'Pantry Jar: Tracks 3 sensors');
  assert.equal((await runLatexFactGate(content, { root })).verdict, 'block');
  assert.equal((await runLatexFactGate(content, { root, allowAsk: ['wrong'] })).verdict, 'block');
  assert.equal((await runLatexFactGate(content, { root, allowAsk: ['pantry-jar'] })).verdict, 'pass');
  assert.equal((await runLatexFactGate(content, { root })).verdict, 'block');
  assert.equal((await runLatexFactGate(doc('', 'Hidden Project'), { root, allowAsk: ['hidden-project'] })).verdict, 'block');
  assert.deepEqual(parseLatexArgs(['cv.tex', '--allow-ask=pantry-jar', '--allow-ask', 'another']).allowAsk, ['pantry-jar', 'another']);
  assert.deepEqual(parseCoverArgs(['--payload=x.json', '--allow-ask=pantry-jar', '--allow-ask', 'another']).args.allowAsk, ['pantry-jar', 'another']);
});

