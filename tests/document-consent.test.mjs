import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import childProcess from 'node:child_process';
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

test('approval cannot bypass checking when cv.md is missing', async t => {
  const root = fixture(t);
  rmSync(join(root, 'cv.md'));
  writeFileSync(join(root, 'article-digest.md'), '### Pantry Jar\n<!-- visibility: ask -->\nTracks 3 sensors\n');
  const content = doc('', 'Pantry Jar: Tracks 3 sensors');
  assert.equal((await runLatexFactGate(content, { root })).verdict, 'skipped');
  const result = await runLatexFactGate(content, { root, allowAsk: ['pantry-jar'] });
  assert.equal(result.verdict, 'block');
  assert.match(result.reason, /allow-ask.*cv\.md/);
});

test('CLI refuses approval combined with a skipped fact check before compilation', t => {
  const root = fixture(t);
  const input = join(root, 'input.tex');
  const output = join(root, 'output.pdf');
  writeFileSync(input, doc('', 'Pantry Jar: Tracks 3 sensors'));
  const result = childProcess.spawnSync(process.execPath, [fileURLToPath(new URL('../generate-latex.mjs', import.meta.url)), input, output, '--compile-only', '--skip-fact-check', '--allow-ask=pantry-jar'], {
    encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /allow-ask.*skip-fact-check/);
  assert.equal(existsSync(output), false);
});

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

