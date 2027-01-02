// tests/latex-validator-cjk.test.mjs: what generate-latex.mjs accepts by section
// title, by script and by engine (#3553).
//
// The engine is passed in, so the result does not depend on the LaTeX install.
// cv-latex-cjk.test.mjs builds a whole Chinese CV and checks it on tectonic.
//
// Run:  node --test tests/latex-validator-cjk.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE, rmSync } from './helpers.mjs';
import { validateLatexContent } from '../generate-latex.mjs';

const tex = (title, preamble = '\\documentclass{article}') => `${preamble}
\\pdfgentounicode=1
\\begin{document}
\\section{${title}}
\\section{Experiencia}
\\section{Proyectos}
\\section{Habilidades}
\\resumeSubheading
\\resumeItem
\\resumeProjectHeading
\\newcommand{\\resumeAwardHeading}[2]{\\resumeProjectHeading{#1}{#2}}
\\end{document}
`;
const issues = (content, engine) => validateLatexContent(content, false, engine).issues;

test('localized section titles are accepted', () => {
  assert.deepEqual(issues(tex('Educación'), 'pdflatex'), []);
});

test('the command reports CJK text as invalid when no CJK package is loaded', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-cjk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'cv.tex'), tex('職務経歴'));
  const run = spawnSync(NODE, [join(ROOT, 'generate-latex.mjs'), join(dir, 'cv.tex')], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.valid, false);
  assert.equal(report.issues.length, 1);
  assert.match(report.issues[0], /^CJK characters detected/);
});

test('tectonic without a CJK package points to the CJK template', () => {
  const found = issues(tex('職務経歴'), 'tectonic');
  assert.equal(found.length, 1);
  assert.match(found[0], /CJK.*--template=cjk/);
});

for (const [what, preamble] of [
  ['xeCJK in a package list', '\\documentclass{article}\n\\usepackage{fontspec,xeCJK}'],
  ['a ctex document class', '\\documentclass[fontset=windows]{ctexart}'],
]) {
  test(`tectonic accepts CJK text with ${what}`, () => {
    assert.deepEqual(issues(tex('職務経歴', preamble), 'tectonic'), []);
  });

  for (const engine of ['pdflatex', null]) {
    test(`${engine ?? 'no engine'} refuses CJK text even with ${what}`, () => {
      assert.match(issues(tex('職務経歴', preamble), engine).join('\n'), /CJK characters detected/);
    });
  }
}

test('a CJK character outside the basic plane is detected', () => {
  assert.match(issues(tex('\u{20000}'), null).join('\n'), /CJK characters detected/);
});

test('the CJK template keeps the slots and commands of the base template', () => {
  const read = (name) => readFileSync(join(ROOT, 'templates', name), 'utf8');
  const slots = (source) => [...new Set(source.match(/\{\{[A-Z_]+\}\}/g))].sort();
  const commands = (source) => [...new Set(source.match(/\\newcommand\{\\resume\w+\}/g))].sort();
  const base = read('cv-template.tex');
  const cjk = read('cv-template.cjk.tex');
  assert.ok(slots(base).length > 5 && commands(base).length > 5);
  assert.deepEqual(slots(cjk), slots(base));
  assert.deepEqual(commands(cjk), commands(base));
});

test('--compile-only skips the template checks a plain document fails', () => {
  const plain = '\\documentclass{article}\\begin{document}Minimal user CV\\end{document}';
  assert.deepEqual(validateLatexContent(plain, true).issues, []);
  const strict = issues(plain, 'pdflatex').join('\n');
  for (const needle of ['\\section{}', 'resumeSubheading', '\\pdfgentounicode=1']) assert.ok(strict.includes(needle), `${needle} not in:\n${strict}`);
});
