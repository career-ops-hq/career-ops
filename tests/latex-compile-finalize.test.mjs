// tests/latex-compile-finalize.test.mjs -- generate-latex.mjs fails the run when
// the PDF never reaches the output path, and cleans up its patched .tex.
//
// A compile that succeeded but could not copy the PDF to the target only set
// postCompileError: `compiled` stayed true and the CLI exited 0 with no PDF at
// the output path. And a failed tectonic compile left `{base}._tectonic.tex`
// in the user's directory, because it was deleted only on success.
//
// The script is copied into a temp workspace with a fake `tectonic` beside it,
// which resolveLatexEngine() prefers as the repo-local engine, so no real TeX
// engine is needed. The fake is a shebang script, so the suite skips on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { linkNodeModules } from './helpers.mjs';

// Probe once whether the repo's dependency tree can be linked into a sandbox, so
// a fresh clone without node_modules skips this suite with the reason instead of
// failing on a child that cannot resolve js-yaml.
const DEPS_PROBE = mkdtempSync(join(tmpdir(), 'latex-finalize-deps-'));
const DEPS_REASON = linkNodeModules(DEPS_PROBE);
rmSync(DEPS_PROBE, { recursive: true, force: true });

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT_FILES = ['generate-latex.mjs', 'path-resolver.mjs', 'tracker-utils.mjs', 'tracker-parse.mjs', 'tracker-aliases.json', 'lib/cli-flags.mjs', 'lib/is-main-module.mjs', 'lib/rename-retry.mjs', 'lib/tex-macros.mjs'];
const TEX = '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n';

// Answers --version, then either writes {outdir}/{base}.pdf or fails like a
// LaTeX error, as FAKE_TECTONIC says.
const FAKE_TECTONIC = `#!${process.execPath}
const { writeFileSync } = require('fs');
const { basename, join } = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('tectonic 0.0.0-fake');
} else if (process.env.FAKE_TECTONIC === 'fail') {
  console.error('! Undefined control sequence.');
  process.exitCode = 1;
} else {
  const outdir = args[args.indexOf('--outdir') + 1];
  const input = args[args.length - 1];
  writeFileSync(join(outdir, basename(input, '.tex') + '.pdf'), '%PDF-1.4 fake');
}
`;

function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'latex-finalize-'));
  for (const file of SCRIPT_FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  // generate-latex.mjs now imports tracker-utils.mjs, whose own closure pulls
  // in several lib/ modules (yaml-document, dir-lock, rename-retry). Copy the
  // whole lib/ tree so the isolated copy resolves every static import, and link
  // the checkout's node_modules so the copied lib/yaml-document.mjs resolves
  // js-yaml. tracker-parse.mjs reads tracker-aliases.json beside itself at load,
  // which the SCRIPT_FILES copy above brings along.
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true });
  const depsReason = linkNodeModules(dir);
  if (depsReason) throw new Error(depsReason);
  const fake = join(dir, 'tectonic');
  writeFileSync(fake, FAKE_TECTONIC);
  chmodSync(fake, 0o755);
  const work = join(dir, 'work');
  mkdirSync(work);
  writeFileSync(join(work, 'cv.tex'), TEX);
  return { dir, work };
}

function runLatex(dir, args, mode) {
  const result = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), ...args, '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, FAKE_TECTONIC: mode, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: '' },
  });
  assert.equal(result.error, undefined, `generate-latex.mjs failed to spawn: ${result.error?.message}`);
  return { ...result, report: JSON.parse(result.stdout) };
}

const skip = process.platform === 'win32' ? 'the fake tectonic is a shebang script' : (DEPS_REASON ?? false);

test('a successful fake compile exits 0 with the PDF at the target', { skip }, () => {
  const { dir, work } = makeWorkspace();
  try {
    const target = join(work, 'out.pdf');
    const result = runLatex(dir, [join(work, 'cv.tex'), target], 'ok');
    assert.equal(result.status, 0, describeSpawn(result, 'want exit 0'));
    assert.equal(result.report.engine, 'tectonic');
    assert.equal(result.report.compiled, true);
    assert.equal(result.report.pdf.path, target);
    assert.ok(existsSync(target), 'no PDF at the target');
    assert.deepEqual(readdirSync(work).sort(), ['cv.tex', 'out.pdf']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a PDF that cannot be copied to the target fails the run', { skip }, () => {
  const { dir, work } = makeWorkspace();
  try {
    // A directory at the output path makes the copy fail after the engine ran.
    const target = join(work, 'out.pdf');
    mkdirSync(target);
    const result = runLatex(dir, [join(work, 'cv.tex'), target], 'ok');
    assert.equal(result.status, 1, describeSpawn(result, 'a finalize failure exited 0'));
    assert.equal(result.report.compiled, false);
    assert.equal(result.report.pdf, undefined);
    assert.match(result.report.postCompileError, /^Failed to finalize PDF: /);
    assert.match(result.stderr, /Failed to finalize PDF: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed tectonic compile removes the patched ._tectonic.tex', { skip }, () => {
  const { dir, work } = makeWorkspace();
  try {
    const result = runLatex(dir, [join(work, 'cv.tex')], 'fail');
    assert.equal(result.status, 1, describeSpawn(result, 'a failed compile exited 0'));
    assert.equal(result.report.compiled, false);
    assert.ok(result.report.compileError, 'no compileError reported');
    assert.ok(!existsSync(join(work, 'cv._tectonic.tex')), 'cv._tectonic.tex was left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pdflatex compiles a private snapshot of the checked source', { skip }, () => {
  const { dir, work } = makeWorkspace();
  try {
    rmSync(join(dir, 'tectonic'));
    const log = join(dir, 'pdflatex.log');
    const fake = join(dir, 'pdflatex');
    writeFileSync(fake, `#!${process.execPath}
const { appendFileSync, writeFileSync } = require('fs');
const { basename, join } = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('pdflatex 0.0.0-fake');
} else {
  const input = args[args.length - 1];
  appendFileSync(process.env.FAKE_PDFLATEX_LOG, input + '\\n');
  const outdir = args.find((a) => a.startsWith('-output-directory=')).slice('-output-directory='.length);
  writeFileSync(join(outdir, basename(input, '.tex') + '.pdf'), '%PDF-1.4 fake');
}
`);
    chmodSync(fake, 0o755);
    const target = join(work, 'out.pdf');
    const result = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), join(work, 'cv.tex'), target, '--compile-only', '--skip-fact-check'], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 30_000,
      env: { ...process.env, PATH: dir, FAKE_PDFLATEX_LOG: log },
    });
    assert.equal(result.status, 0, describeSpawn(result, 'want exit 0'));
    const report = JSON.parse(result.stdout);
    assert.equal(report.engine, 'pdflatex');
    assert.equal(report.compiled, true);
    const inputs = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(inputs.length, 2, 'two pdflatex passes');
    for (const input of inputs) {
      assert.notEqual(join(input), join(work, 'cv.tex'));
      assert.match(basename(input), /^cv\._pdflatex\./);
      assert.equal(existsSync(input), false, 'staged source must be removed');
    }
    assert.deepEqual(readdirSync(work).sort(), ['cv.tex', 'out.pdf']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
