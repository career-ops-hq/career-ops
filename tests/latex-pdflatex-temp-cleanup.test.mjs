// tests/latex-pdflatex-temp-cleanup.test.mjs -- pdfLaTeX compiles a uniquely
// named snapshot, so a failure has to take the temporary PDF with it. The old
// cleanup skipped pdfLaTeX (only Tectonic removed its copy), leaving
// `{base}._pdflatex.<pid>.<uuid>.pdf` in the user's directory after a failed
// finalize; a failed last pass must leave nothing behind either.
//
// The fake pdflatex ends through process.exitCode, never process.exit():
// the runner refuses any discovered suite whose source calls process.exit().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkNodeModules } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT_FILES = ['generate-latex.mjs', 'path-resolver.mjs', 'tracker-utils.mjs', 'tracker-parse.mjs', 'tracker-aliases.json', 'lib/cli-flags.mjs', 'lib/is-main-module.mjs', 'lib/rename-retry.mjs', 'lib/tex-macros.mjs'];
const TEX = '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n';
const skip = process.platform === 'win32' && 'the fake pdflatex is a shebang script';

function makeWorkspace(t, fakeSource) {
  const dir = mkdtempSync(join(tmpdir(), 'latex-pdflatex-cleanup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of SCRIPT_FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  // generate-latex.mjs imports tracker-utils.mjs, which needs the rest of lib/ and js-yaml.
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true });
  const depsReason = linkNodeModules(dir);
  if (depsReason) throw new Error(depsReason);
  const fake = join(dir, 'pdflatex');
  writeFileSync(fake, `#!${process.execPath}\n${fakeSource}\n`);
  chmodSync(fake, 0o755);
  const work = join(dir, 'work');
  mkdirSync(work);
  writeFileSync(join(work, 'cv.tex'), TEX);
  return { dir, work };
}

test('a failed last pdflatex pass leaves no temporary PDF behind', { skip }, t => {
  const fakeSource = `const { appendFileSync, readFileSync, writeFileSync } = require('fs');
const { basename, join } = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('pdflatex 0.0.0-fake');
} else {
  const input = args[args.length - 1];
  const outdir = args.find((a) => a.startsWith('-output-directory=')).slice('-output-directory='.length);
  const base = basename(input, '.tex');
  appendFileSync(process.env.FAKE_PDFLATEX_LOG, 'pass');
  writeFileSync(join(outdir, base + '.pdf'), '%PDF-1.4 partial');
  if (readFileSync(process.env.FAKE_PDFLATEX_LOG, 'utf8').length > 4) {
    writeFileSync(join(outdir, base + '.log'), '! Undefined control sequence.');
    process.exitCode = 1;
  }
}`;
  const { dir, work } = makeWorkspace(t, fakeSource);
  const log = join(dir, 'pdflatex.log');
  const target = join(work, 'out.pdf');
  const result = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), join(work, 'cv.tex'), target, '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, PATH: dir, FAKE_PDFLATEX_LOG: log },
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.engine, 'pdflatex');
  assert.equal(report.compiled, false);
  assert.match(report.compileError, /Undefined control sequence/);
  assert.deepEqual(readdirSync(work).sort(), ['cv.tex'], 'temporary pdflatex PDF left behind');
});

test('a pdflatex finalize failure removes the temporary PDF', { skip }, t => {
  const fakeSource = `const { existsSync, symlinkSync, writeFileSync } = require('fs');
const { basename, join } = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('pdflatex 0.0.0-fake');
} else {
  const input = args[args.length - 1];
  const outdir = args.find((a) => a.startsWith('-output-directory=')).slice('-output-directory='.length);
  if (!existsSync(process.env.FAKE_PDFLATEX_TARGET)) {
    symlinkSync(process.env.FAKE_PDFLATEX_OUTSIDE, process.env.FAKE_PDFLATEX_TARGET);
  }
  writeFileSync(join(outdir, basename(input, '.tex') + '.pdf'), '%PDF-1.4 fake');
}`;
  const { dir, work } = makeWorkspace(t, fakeSource);
  const outside = join(dir, 'outside.txt');
  writeFileSync(outside, 'keep-me');
  const target = join(work, 'out.pdf');
  const result = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), join(work, 'cv.tex'), target, '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, PATH: dir, FAKE_PDFLATEX_TARGET: target, FAKE_PDFLATEX_OUTSIDE: outside },
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.engine, 'pdflatex');
  assert.equal(report.compiled, false);
  assert.match(report.postCompileError, /^Failed to finalize PDF: .*symbolic link/);
  assert.equal(readFileSync(outside, 'utf8'), 'keep-me');
  assert.deepEqual(readdirSync(work).sort(), ['cv.tex', 'out.pdf'], 'temporary pdflatex PDF left behind');
});
