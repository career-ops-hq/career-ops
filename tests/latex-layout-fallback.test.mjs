// tests/latex-layout-fallback.test.mjs — checkLayoutEdit() and
// `generate-latex.mjs --layout-base` (#9920).
//
// latex-tex refuses layouts outside its two families. The fallback lets the
// agent edit a copy of such a .tex directly; this gate blocks a changed
// preamble or an unescaped `35%`, warns on format drift, and still hands the
// result to the CV fact gate. Every CLI case exits before a LaTeX engine is
// needed. Fixtures are fictional.
//
// Run:  node --test tests/latex-layout-fallback.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLayoutEdit } from '../lib/latex-content.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCE = readFileSync(join(ROOT, 'examples/latex-tex/custom-layout.tex'), 'utf8');
const BULLET = String.raw`  \item Cut deploy time by 40\% by moving builds to a shared cache.`;

const edit = (from, to, tex = SOURCE) => {
  assert.ok(tex.includes(from), `fixture no longer contains: ${from}`);
  return tex.replace(from, to);
};

test('an untouched copy passes with nothing to report', () => {
  assert.deepEqual(checkLayoutEdit(SOURCE, SOURCE), { valid: true, errors: [], warnings: [] });
});

test('a copy with Windows line endings passes', () => {
  assert.equal(checkLayoutEdit(SOURCE, SOURCE.replace(/\n/g, '\r\n')).valid, true);
});

test('rewording a bullet with the source macros passes', () => {
  const edited = edit(BULLET, String.raw`  \item Cut \textbf{CI} deploy time by 40\% with a shared build cache.`)
    .replace(String.raw`\cvskills{Languages}{Go, Python, SQL}`, String.raw`\cvskills{Languages}{Python, Go, SQL}`);
  assert.deepEqual(checkLayoutEdit(SOURCE, edited), { valid: true, errors: [], warnings: [] });
});

test('a changed preamble blocks and names the line', () => {
  const result = checkLayoutEdit(SOURCE, edit('margin=15mm', 'margin=10mm'));
  assert.equal(result.valid, false);
  assert.match(result.errors[0], /preamble differs .* line 4/);
});

test('a new package in the preamble blocks', () => {
  const result = checkLayoutEdit(SOURCE, edit('\\usepackage{enumitem}\n', '\\usepackage{enumitem}\n\\usepackage{xcolor}\n'));
  assert.equal(result.valid, false);
});

test('an unescaped percent after a number blocks; escaped, commented and URL percents do not', () => {
  const blocked = checkLayoutEdit(SOURCE, edit('40\\%', '40%'));
  assert.equal(blocked.valid, false);
  assert.match(blocked.errors.join('\n'), /unescaped "%" after a number/);

  for (const line of [
    String.raw`  \item Cut deploy time by 45\% with a cache. % was 40`,
    '% old bullet: grew revenue 45% in 2019',
    String.raw`  \item Wrote the \href{https://example.com/a%20b}{migration guide}.`,
  ]) {
    const result = checkLayoutEdit(SOURCE, edit(BULLET, line));
    assert.deepEqual(result.errors, [], line);
  }
});

test('a percent stuck to a word warns, while deliberate comments and line joins do not', () => {
  const glued = checkLayoutEdit(SOURCE, edit(BULLET, '  \\item Cut cost by half% of the old budget.'));
  assert.equal(glued.valid, true);
  assert.match(glued.warnings.join('\n'), /after a word/);
  for (const line of ['  \\item Cut deploy time. % reviewer note', '  \\item Cut deploy time.%', '  \\item \\textbf{Cut} deploy time}%']) {
    assert.deepEqual(checkLayoutEdit(SOURCE, edit(BULLET, line)).warnings.filter((w) => w.includes('after a word')), [], line);
  }
});

test('a layout latex-tex already supports is refused', () => {
  const supported = readFileSync(join(ROOT, 'examples/latex-tex/resume-subheading.tex'), 'utf8');
  const result = checkLayoutEdit(supported, supported);
  assert.equal(result.valid, false);
  assert.match(result.errors[0], /supported \(resumeSubheading\)/);
});

test('commands and environments the source never uses are warnings', () => {
  const result = checkLayoutEdit(SOURCE, edit(BULLET, String.raw`  \item \textcolor{blue}{Cut} deploy time by 40\%. \begin{small}x\end{small}`));
  assert.equal(result.valid, true);
  assert.match(result.warnings.join('\n'), /\\textcolor/);
  assert.match(result.warnings.join('\n'), /Environments .*small/);
});

test('stray special characters warn only on edited lines, and & is fine inside a table', () => {
  const stray = checkLayoutEdit(SOURCE, edit(BULLET, '  \\item Built C# tools for R&D in snake_case.'));
  assert.equal(stray.valid, true);
  for (const ch of ['#', '&', '_']) assert.match(stray.warnings.join('\n'), new RegExp(`unescaped "\\${ch}"`));

  const table = edit(BULLET, '\\begin{tabular}{ll}\nGo & Python \\\\\n\\end{tabular}');
  assert.deepEqual(checkLayoutEdit(SOURCE, table).warnings.filter((w) => w.includes('"&"')), []);
});

test('a table opened with a space before the brace still exempts its & separators', () => {
  const table = edit(BULLET, '\\begin {tabular}{ll}\nGo & Python \\\\\n\\end {tabular}');
  assert.deepEqual(checkLayoutEdit(SOURCE, table).warnings.filter((w) => w.includes('"&"')), []);
});

test('an unescaped percent blocks after any run of spaces', () => {
  for (const spaced of ['40 %', '40  %', '40\t%']) {
    assert.equal(checkLayoutEdit(SOURCE, edit('40\\%', spaced)).valid, false, JSON.stringify(spaced));
  }
});

test('a \\begin{document} inside a macro definition is not the boundary', () => {
  const source = '\\newcommand{\\cvstart}{\\begin{document}}\n' + SOURCE;
  const result = checkLayoutEdit(source, edit('margin=15mm', 'margin=10mm', source));
  assert.equal(result.valid, false);
  assert.match(result.errors[0], /preamble differs/);
});

test('verbatim text is literal: its \\end{document} does not end the body and its % is no comment', () => {
  const block = '\\begin{verbatim}\n\\end{document}\nExample 40% faster\n\\end{verbatim}\n';
  const source = edit('\\begin{itemize}', block + '\\begin{itemize}');
  assert.equal(checkLayoutEdit(source, edit('40\\%', '40%', source)).valid, false, 'a bullet after the verbatim block went unchecked');
  assert.deepEqual(checkLayoutEdit(source, edit('Example 40% faster', 'Example 45% faster', source)).errors, []);
});

test('an \\iffalse inside a comment environment does not hide the document boundary', () => {
  const source = edit('\\usepackage{enumitem}\n', '\\usepackage{enumitem}\n\\usepackage{comment}\n\\begin{comment}\n\\iffalse\n\\end{comment}\n');
  assert.deepEqual(checkLayoutEdit(source, source), { valid: true, errors: [], warnings: [] });
});

test('commented verbatim markers open nothing, and text after \\end{verbatim} is checked', () => {
  const commented = edit(BULLET, '% \\begin{verbatim}\nGrew revenue 40% in 2019\n% \\end{verbatim}');
  assert.equal(checkLayoutEdit(SOURCE, commented).valid, false);
  const trailing = edit(BULLET, '\\begin{verbatim}\nx\n\\end{verbatim} Grew revenue 40% in 2019');
  assert.equal(checkLayoutEdit(SOURCE, trailing).valid, false);
});

test('a \\verb with * as its delimiter does not open a verbatim environment', () => {
  const source = edit('\\begin{itemize}', 'See \\verb**\\begin{verbatim}* here.\n\\begin{itemize}');
  assert.equal(checkLayoutEdit(source, edit('40\\%', '40%', source)).valid, false);
});

test('a verbatim block added to the body is still reported as drift', () => {
  const result = checkLayoutEdit(SOURCE, edit(BULLET, BULLET + '\n\\begin{verbatim}\nlog line\n\\end{verbatim}'));
  assert.match(result.warnings.join('\n'), /Environments .*verbatim/);
});

test('a line moved out of a source verbatim block is checked like new text', () => {
  const source = edit('\\begin{itemize}', '\\begin{verbatim}\nGrew revenue 40% in 2019\n\\end{verbatim}\n\\begin{itemize}');
  const moved = edit(BULLET, 'Grew revenue 40% in 2019', source);
  assert.equal(checkLayoutEdit(source, moved).valid, false);
});

test('section titles with an optional argument or nested braces are compared', () => {
  const nested = checkLayoutEdit(SOURCE, edit('\\cvsection{Skills}', '\\cvsection{The {Go} stack}'));
  assert.match(nested.warnings.join('\n'), /not in the source: The \{Go\} stack/);
  const optional = checkLayoutEdit(SOURCE, edit('\\cvsection{Skills}', '\\cvsection[short]{Hobbies}'));
  assert.match(optional.warnings.join('\n'), /not in the source: Hobbies/);
});

test('added and removed sections warn', () => {
  const result = checkLayoutEdit(SOURCE, edit('\\cvsection{Skills}', '\\cvsection{Hobbies}'));
  assert.equal(result.valid, true);
  assert.match(result.warnings.join('\n'), /not in the source: Hobbies/);
  assert.match(result.warnings.join('\n'), /removed from the source: Skills/);
});

function fixtureRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'latex-layout-fallback-'));
  try {
    const source = join(root, 'resume.tex');
    const edited = join(root, 'edited.tex');
    writeFileSync(source, SOURCE);
    const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'generate-latex.mjs'), ...args], {
      cwd: ROOT,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    run({ root, source, edited, cli });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('generate-latex --layout-base blocks a changed preamble before compiling', () => fixtureRoot(({ source, edited, cli }) => {
  writeFileSync(edited, edit('margin=15mm', 'margin=10mm'));
  const result = cli(edited, '--compile-only', '--layout-base', source);
  assert.equal(result.status, 1, describeSpawn(result));
  const report = JSON.parse(result.stdout);
  assert.equal(report.compiled, false);
  assert.equal(report.layoutCheck.verdict, 'block');
  assert.match(report.issues[0], /preamble differs/);
}));

test('generate-latex --layout-base still runs the fact gate on the edited file', () => fixtureRoot(({ root, source, edited, cli }) => {
  writeFileSync(join(root, 'cv.md'), '# Jordan Example\n\n- Cut deploy time by 40% by moving builds to a shared cache.\n');
  writeFileSync(edited, edit('40\\%', '85\\%'));
  const result = cli(edited, '--compile-only', '--layout-base', source);
  assert.equal(result.status, 1, describeSpawn(result));
  const report = JSON.parse(result.stdout);
  assert.equal(report.compiled, false);
  assert.equal(report.factCheck?.verdict, 'block', describeSpawn(result));
  // 99.9% is only in the source .tex: the layout base counted as evidence.
  assert.doesNotMatch(report.factCheck.reason, /99\.9/);
}));

test('generate-latex --layout-base takes exactly one non-empty path', () => fixtureRoot(({ source, edited, cli }) => {
  writeFileSync(edited, SOURCE);
  for (const args of [['--layout-base', source, '--layout-base', source], ['--layout-base=']]) {
    const result = cli(edited, '--compile-only', ...args);
    assert.ok(exitedNonZero(result), describeSpawn(result));
    assert.doesNotMatch(result.stdout, /"compiled": true/);
  }
}));

// The fake pdflatex is a shebang script, as in latex-pdflatex-temp-cleanup;
// it sets process.exitCode only, as discovered suites may not exit early.
const SCRIPT_FILES = ['generate-latex.mjs', 'path-resolver.mjs', 'lib/cli-flags.mjs', 'lib/is-main-module.mjs', 'lib/rename-retry.mjs', 'lib/tex-macros.mjs', 'lib/latex-content.mjs', 'lib/latex-escape.mjs'];
const skipFakeEngine = process.platform === 'win32' && 'the fake pdflatex is a shebang script';

test('generate-latex --layout-base searches the source folder and writes nothing there', { skip: skipFakeEngine }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-layout-resources-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of SCRIPT_FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  const fake = join(dir, 'pdflatex');
  writeFileSync(fake, `#!${process.execPath}
const { appendFileSync, writeFileSync } = require('fs');
const { basename, join } = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('pdflatex 0.0.0-fake');
} else {
  const input = args[args.length - 1];
  const outdir = args.find((a) => a.startsWith('-output-directory=')).slice('-output-directory='.length);
  appendFileSync(process.env.FAKE_PDFLATEX_CWD, process.cwd() + '\\n');
  appendFileSync(process.env.FAKE_PDFLATEX_INPUT, input + '\\n');
  writeFileSync(join(outdir, basename(input, '.tex') + '.pdf'), '%PDF-1.4 fake');
}
`);
  chmodSync(fake, 0o755);
  const sourceDir = join(dir, 'resume');
  const outputDir = join(dir, 'output');
  mkdirSync(sourceDir);
  mkdirSync(outputDir);
  writeFileSync(join(sourceDir, 'resume.tex'), SOURCE);
  writeFileSync(join(sourceDir, 'layout.cls'), '% a class file the source would load\n');
  writeFileSync(join(outputDir, 'edited.tex'), edit(BULLET, String.raw`  \item Cut deploy time by 40\% with a shared build cache.`));
  const cwdLog = join(dir, 'cwd.log');
  const inputLog = join(dir, 'input.log');
  const result = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), join(outputDir, 'edited.tex'), join(outputDir, 'edited.pdf'),
    '--compile-only', '--skip-fact-check', '--layout-base', join(sourceDir, 'resume.tex')], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, PATH: dir, FAKE_PDFLATEX_CWD: cwdLog, FAKE_PDFLATEX_INPUT: inputLog },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.equal(JSON.parse(result.stdout).compiled, true);
  // Compare real paths: on macOS the temp folder is /var, a link to /private/var,
  // and process.cwd() reports the resolved form.
  for (const cwd of readFileSync(cwdLog, 'utf8').trim().split('\n')) assert.equal(realpathSync(cwd), realpathSync(sourceDir));
  for (const input of readFileSync(inputLog, 'utf8').trim().split('\n')) assert.equal(realpathSync(dirname(input)), realpathSync(outputDir));
  assert.deepEqual(readdirSync(sourceDir).sort(), ['layout.cls', 'resume.tex'], 'the compile snapshot was left in the source folder');
  assert.ok(readdirSync(outputDir).includes('edited.pdf'));
});

test('a cancelled --layout-base run removes its source snapshot', { skip: skipFakeEngine }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-layout-signal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of SCRIPT_FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  const started = join(dir, 'started');
  const fake = join(dir, 'pdflatex');
  writeFileSync(fake, `#!${process.execPath}
const { writeFileSync } = require('fs');
if (process.argv[2] === '--version') {
  console.log('pdflatex 0.0.0-fake');
} else {
  writeFileSync(process.env.FAKE_PDFLATEX_STARTED, '');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  process.exitCode = 1;
}
`);
  chmodSync(fake, 0o755);
  const privateTmp = join(dir, 'tmp');
  mkdirSync(privateTmp);
  writeFileSync(join(dir, 'resume.tex'), SOURCE);
  writeFileSync(join(dir, 'edited.tex'), SOURCE);
  const child = spawn(process.execPath, [join(dir, 'generate-latex.mjs'), join(dir, 'edited.tex'),
    '--compile-only', '--skip-fact-check', '--layout-base', join(dir, 'resume.tex')], {
    cwd: dir,
    env: { ...process.env, PATH: dir, TMPDIR: privateTmp, FAKE_PDFLATEX_STARTED: started },
    stdio: 'ignore',
  });
  const exited = new Promise((resolveExit) => child.on('exit', (code, signal) => resolveExit({ code, signal })));
  for (let i = 0; i < 200 && !readdirSync(dir).includes('started'); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(readdirSync(dir).includes('started'), 'the fake engine never started');
  assert.equal(readdirSync(privateTmp).filter((name) => name.startsWith('career-ops-layout-base-')).length, 1);
  child.kill('SIGTERM');
  const { code, signal } = await exited;
  assert.equal(signal, null, 'the run died to the signal instead of cleaning up');
  assert.equal(code, 143);
  assert.deepEqual(readdirSync(privateTmp).filter((name) => name.startsWith('career-ops-layout-base-')), []);
});
