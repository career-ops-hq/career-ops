// tests/latex-security-and-temp-guards.test.mjs — regression tests for
// generate-latex.mjs (symlink/dir target refusal, unique ._tectonic temp files,
// CLI positional bounds, --source validation) and build-cv-latex.mjs (isolated
// mkdtemp self-test, symlink target refusal, unknown flag/positional checks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkNodeModules } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GEN = join(ROOT, 'generate-latex.mjs');
const BUILD = join(ROOT, 'build-cv-latex.mjs');
const SCRIPT_FILES = ['generate-latex.mjs', 'path-resolver.mjs', 'tracker-utils.mjs', 'tracker-parse.mjs', 'tracker-aliases.json', 'lib/cli-flags.mjs', 'lib/is-main-module.mjs', 'lib/rename-retry.mjs', 'lib/tex-macros.mjs'];
const TEX = '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n';

test('generate-latex CLI rejects blank --source and excess positional arguments', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-latex-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tex = join(dir, 'cv.tex');
  writeFileSync(tex, TEX);

  const eqBlankSrc = spawnSync(process.execPath, [GEN, tex, '--source=', '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(eqBlankSrc.status, 1);
  assert.match(eqBlankSrc.stderr, /--source/);

  const wsBlankSrc = spawnSync(process.execPath, [GEN, tex, '--source', '   ', '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(wsBlankSrc.status, 1);
  assert.match(wsBlankSrc.stderr, /--source requires a non-empty file path/);

  const extraPos = spawnSync(process.execPath, [GEN, tex, join(dir, 'out.pdf'), 'extra.pdf', '--compile-only'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(extraPos.status, 1);
  assert.match(extraPos.stderr, /unexpected argument/);
});

// Probe once whether the repo's dependency tree can be linked into a sandbox, so
// a fresh clone without node_modules skips the isolated-copy test with the
// reason instead of failing on a child that cannot resolve js-yaml.
const DEPS_PROBE = mkdtempSync(join(tmpdir(), 'latex-sec-deps-'));
const DEPS_REASON = linkNodeModules(DEPS_PROBE);
rmSync(DEPS_PROBE, { recursive: true, force: true });

const skipPosix = process.platform === 'win32'
  ? 'uses a shebang fake tectonic script and POSIX symlinks'
  : (DEPS_REASON ?? false);

test('generate-latex uses unique ._tectonic temps and refuses to overwrite symlink targets', { skip: skipPosix }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-latex-sec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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
  writeFileSync(fake, `#!${process.execPath}
const { writeFileSync } = require('fs');
const { basename, join } = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('tectonic 0.0.0-fake');
} else {
  const outdir = args[args.indexOf('--outdir') + 1];
  const input = args[args.length - 1];
  if (basename(input) === 'cv._tectonic.tex') {
    console.error('used predictable temp filename');
    process.exitCode = 2;
  } else {
    writeFileSync(join(outdir, basename(input, '.tex') + '.pdf'), '%PDF-1.4 safe');
  }
}
`);
  chmodSync(fake, 0o755);

  const work = join(dir, 'work');
  mkdirSync(work);
  const texPath = join(work, 'cv.tex');
  writeFileSync(texPath, TEX);

  // Even a pre-existing symlink at cv._tectonic.tex cannot be followed or block compilation.
  const outside = join(dir, 'outside.txt');
  writeFileSync(outside, 'keep-me');
  symlinkSync(outside, join(work, 'cv._tectonic.tex'));

  const outPdf = join(work, 'out.pdf');
  const ok = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), texPath, outPdf, '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readFileSync(outside, 'utf8'), 'keep-me');
  assert.equal(readFileSync(outPdf, 'utf8'), '%PDF-1.4 safe');

  // Symlinked target output PDF (including dangling symlink) is refused without touching target.
  const symPdf = join(work, 'sym.pdf');
  symlinkSync(outside, symPdf);
  const refused = spawnSync(process.execPath, [join(dir, 'generate-latex.mjs'), texPath, symPdf, '--compile-only', '--skip-fact-check'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(refused.status, 1);
  const report = JSON.parse(refused.stdout);
  assert.equal(report.compiled, false);
  assert.match(report.postCompileError, /^Failed to finalize PDF: refusing to overwrite symbolic link/);
  assert.equal(readFileSync(outside, 'utf8'), 'keep-me');
});

test('build-cv-latex rejects bad flags/excess args, refuses symlink output, and keeps tmpdir clean on --test', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-build-latex-guards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const helpRes = spawnSync(process.execPath, [BUILD, '--help'], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage:/);

  const badFlag = spawnSync(process.execPath, [BUILD, '--bogus'], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  assert.equal(badFlag.status, 1);
  assert.match(badFlag.stderr, /Unknown option/);

  const emptyTpl = spawnSync(process.execPath, [BUILD, 'a.json', 'b.tex', '--template='], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  assert.equal(emptyTpl.status, 1);

  const input = join(dir, 'in.json');
  writeFileSync(input, JSON.stringify({
    name: 'Ada Lovelace',
    contact_line: 'ada@example.com',
    education: [{ institution: 'Uni', location: 'LDN', degree: 'BSc', dates: '2020' }],
    experience: [{ company: 'Lab', dates: '2024', role: 'Engineer', location: 'LDN', bullets: ['Built things'] }],
    projects: [],
    skills: [{ category: 'Lang', items: 'JS' }],
  }));
  const extraArg = spawnSync(process.execPath, [BUILD, input, join(dir, 'out.tex'), 'extra.tex'], {
    cwd: ROOT, encoding: 'utf8', timeout: 30_000, env: { ...process.env, CAREER_OPS_ROOT: dir },
  });
  assert.equal(extraArg.status, 1);
  assert.match(extraArg.stderr, /Usage:/);

  if (process.platform !== 'win32') {
    const outside = join(dir, 'outside.tex');
    writeFileSync(outside, 'untouched');
    const symOut = join(dir, 'sym.tex');
    symlinkSync(outside, symOut);
    const symRun = spawnSync(process.execPath, [BUILD, input, symOut], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000, env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(symRun.status, 1);
    assert.match(symRun.stderr, /Refusing to overwrite symbolic link/);
    assert.equal(readFileSync(outside, 'utf8'), 'untouched');
  }

  // Preserve permissions and honor read-only targets on POSIX.
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
    const privOut = join(dir, 'private.tex');
    writeFileSync(privOut, 'old', { mode: 0o600 });
    chmodSync(privOut, 0o600);
    const privRes = spawnSync(process.execPath, [BUILD, input, privOut], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000, env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(privRes.status, 0, privRes.stderr);
    assert.equal(statSync(privOut).mode & 0o777, 0o600);

    const roOut = join(dir, 'readonly.tex');
    writeFileSync(roOut, 'keep me', { mode: 0o444 });
    chmodSync(roOut, 0o444);
    const roRes = spawnSync(process.execPath, [BUILD, input, roOut], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000, env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(roRes.status, 1);
    assert.equal(readFileSync(roOut, 'utf8'), 'keep me');
    assert.equal(readdirSync(dir).some((name) => name.startsWith('.readonly.tex.part.')), false);
    chmodSync(roOut, 0o644);
  }

  // Self-test uses an isolated mkdtempSync folder and cleans its own temp dir completely.
  const isoTmp = join(dir, 'iso-tmp');
  mkdirSync(isoTmp, { recursive: true });
  const selfRes = spawnSync(process.execPath, [BUILD, '--test'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, TMPDIR: isoTmp, TEMP: isoTmp, TMP: isoTmp },
  });
  assert.equal(selfRes.status, 0, selfRes.stderr);
  const report = JSON.parse(selfRes.stdout);
  assert.equal(report.status, 'self-test-passed');
  assert.equal(dirname(dirname(report.path)), isoTmp);
  assert.equal(existsSync(dirname(report.path)), false);
  assert.deepEqual(readdirSync(isoTmp), []);
  assert.equal(readdirSync(dir).includes('out.tex'), false);
});
