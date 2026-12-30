#!/usr/bin/env node

/**
 * generate-latex.mjs — Validate and compile a generated .tex CV file to PDF
 *
 * Usage:
 *   node generate-latex.mjs <input.tex> [output.pdf]
 *   node generate-latex.mjs <input.tex> [output.pdf] --compile-only
 *
 * Default: validates career-ops template structure (from templates/cv-template.tex).
 * --compile-only: skip template validation; compile any user-owned .tex (latex-tex mode).
 * --source <path>: an extra fact-gate source, repeatable (latex-tex passes the user's own .tex).
 * --skip-fact-check: compile without the fact gate.
 * --layout-base <path>: the user's own .tex in a layout latex-tex cannot extract;
 *   the input is a directly edited copy of it, and a changed preamble or an
 *   unescaped `35%` blocks before the fact gate (lib/latex-content.mjs
 *   checkLayoutEdit, #9920). The file also counts as a fact-gate source.
 *
 * Both modes run the CV fact gate (verify-cv-facts.mjs) on the .tex before
 * compiling, when the data root has a cv.md to check against — the same
 * condition generate-pdf.mjs uses. A blocked document is not compiled.
 *
 * Requires: a repo-local tectonic (`node install-latex-engine.mjs`, see
 * install-latex-engine.mjs), or tectonic / pdflatex on PATH.
 *
 * LATEX_COMPILE_TIMEOUT_MS sets the engine's budget for one compile. The default
 * (120 s) is sized for rendering a CV, which is a few seconds on a warm cache.
 * It is not sized for tectonic's first run on a cold cache, where the same
 * budget goes to downloading the TeX bundle (#8904): that fetch belongs to a
 * setup step of its own (`node warm-latex-cache.mjs`), which raises this
 * variable for its own run instead of leaving the download inside a template
 * check's budget.
 */

import { randomUUID } from 'crypto';
import { readFile, writeFile, stat, copyFile, rm } from 'fs/promises';
import { resolve, basename, dirname, join } from 'path';
import { execFileSync } from 'child_process';
import { accessSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
import { fileURLToPath } from 'url';
import { isMainModule } from './lib/is-main-module.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { callsTexCommand, definesTexCommand } from './lib/tex-macros.mjs';
import { checkLayoutEdit } from './lib/latex-content.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));

// One compile's budget. A caller that expects a cold cache (the setup step)
// raises it through the environment rather than this file guessing. The value
// has to be a whole number of milliseconds: execFileSync rejects a fractional
// timeout with ERR_OUT_OF_RANGE before the engine starts, which would report a
// failed compile for a valid document.
const DEFAULT_COMPILE_TIMEOUT_MS = 120_000;

export function compileTimeoutMs(env = process.env) {
  const raw = Number(env.LATEX_COMPILE_TIMEOUT_MS);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_COMPILE_TIMEOUT_MS;
}

const COMPILE_TIMEOUT_MS = compileTimeoutMs();

const INSTALL_HINT = 'node install-latex-engine.mjs';

// Education, Projects and Skills. Work Experience is optional since #2504: build-cv-latex.mjs
// drops the section, header included, when a payload has no experience.
const MIN_SECTIONS = 3;

const REQUIRED_COMMANDS = [
  '\\\\resumeSubheading',
  '\\\\resumeItem',
  '\\\\resumeProjectHeading',
];

// Awards render through their own heading — reusing \resumeProjectHeading
// drags the next section title into the last award line, and a plain
// \resumeSubHeadingListStart opens a paragraph gap between two one-line
// awards. But the command arrived with this release's templates: a .tex
// exported from the previous one has no awards section that calls it and no
// definition either, and requiring the name outright rejected those files
// before they could compile (--compile-only, the documented way round a
// rejected export, also skips the other template checks).
//
// So the award heading is required only when the document calls it. A
// document that never calls it cannot be missing it, and one that does call
// it has to define it — a bare call is an undefined control sequence.
const AWARD_HEADING_COMMAND = 'resumeAwardHeading';

// Proper Unicode script test (not a hand-picked codepoint range) so
// supplementary-plane ideographs (CJK Unified Ideographs Extension B and
// later, e.g. U+20000+) are covered, not just the BMP. Needs the `u` flag --
// without it, \p{Script=...} throws, and a bare codepoint-range class only
// ever sees UTF-16 surrogate halves for anything above U+FFFF, never the
// real character.
const CJK_RE = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;

// xeCJK (Latin-doc CJK) or ctex (Chinese-doc-class CJK) means the .tex
// already loads a CJK-capable font setup (see templates/cv-template.cjk.tex).
// Matches xeCJK/ctex anywhere in a \usepackage package list (not just as the
// sole argument, e.g. `\usepackage{fontspec,xeCJK}`), and ctex's own document
// classes (`\documentclass{ctexart}` and friends), which auto-configure
// xeCJK/LuaTeX-ja/CJK depending on engine without a separate \usepackage.
const CJK_PACKAGE_RE = /\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(?:xeCJK|ctex)\b[^}]*\}|\\documentclass(?:\[[^\]]*\])?\{ctex(?:art|rep|book)?\}/;

/**
 * Where install-latex-engine.mjs puts tectonic: next to the scripts.
 * @param {string} [root]
 * @param {string} [platform]
 * @returns {string}
 */
export function localTectonicPath(root = ROOT, platform = process.platform) {
  return join(root, platform === 'win32' ? 'tectonic.exe' : 'tectonic');
}

// The binary resolveLatexEngine() last succeeded with, so the compile runs the
// executable it probed (the repo-local path, not whatever is on PATH).
let resolvedEngineBin = null;

/**
 * Resolve the LaTeX engine, preferring tectonic (XeTeX backend, supports CJK
 * via fontspec/xeCJK) over pdflatex (no CJK support). A repo-local tectonic
 * from install-latex-engine.mjs is tried before PATH.
 * @returns {string|null}
 */
export function resolveLatexEngine() {
  const local = localTectonicPath();
  const localStat = lstatSync(local, { throwIfNoEntry: false });
  const candidates = [
    ...(localStat && localStat.isFile() && !localStat.isSymbolicLink() ? [{ name: 'tectonic', bin: local }] : []),
    { name: 'tectonic', bin: 'tectonic' },
    { name: 'pdflatex', bin: 'pdflatex' },
  ];
  for (const candidate of candidates) {
    try {
      execFileSync(candidate.bin, ['--version'], { stdio: 'pipe', timeout: 15_000 });
      resolvedEngineBin = candidate.bin;
      return candidate.name;
    } catch { /* not found */ }
  }
  resolvedEngineBin = null;
  return null;
}

/**
 * @param {string} content
 * @param {boolean} compileOnly
 * @param {string|null} [engine] - resolved LaTeX engine ('tectonic'/'pdflatex'/null); affects CJK handling
 * @returns {{ issues: string[], counts: object }}
 */
export function validateLatexContent(content, compileOnly, engine = null) {
  const issues = [];
  let resumeItemCount = 0;
  let subheadingCount = 0;
  let projectHeadingCount = 0;

  if (!content.includes('\\begin{document}')) {
    issues.push('Missing \\begin{document}');
  }
  if (!content.includes('\\end{document}')) {
    issues.push('Missing \\end{document}');
  }

  if (compileOnly) {
    return {
      issues,
      counts: { resumeItems: 0, subheadings: 0, projectHeadings: 0 },
    };
  }

  const sectionCount = (content.match(/\\section\{/g) || []).length;
  if (sectionCount < MIN_SECTIONS) {
    issues.push(`Expected at least ${MIN_SECTIONS} \\section{} blocks (Education, Projects, Skills, and Work Experience when there is any — or localized equivalents), found ${sectionCount}`);
  }

  if (CJK_RE.test(content)) {
    const hasCjkPackage = CJK_PACKAGE_RE.test(content);
    if (engine === 'tectonic' && hasCjkPackage) {
      // tectonic's backend is XeTeX, so fontspec/xeCJK (loaded by
      // templates/cv-template.cjk.tex) can render CJK glyphs — no issue.
    } else if (engine === 'tectonic') {
      issues.push('CJK characters detected but no CJK package (xeCJK/ctex) is loaded. Generate from the CJK-aware template instead: `node build-cv-latex.mjs <input.json> <output.tex> --template=cjk` (templates/cv-template.cjk.tex), or use `pdf` mode (HTML to PDF, which renders CJK) for these CVs.');
    } else {
      issues.push(`CJK characters detected. This CJK-aware LaTeX path needs a XeTeX-based engine (fontspec/xeCJK) — pdfLaTeX cannot compile it. Install tectonic (\`${INSTALL_HINT}\`, one-time download) and regenerate from the CJK-aware template (\`--template=cjk\`), or use \`pdf\` mode (HTML to PDF, which renders CJK) for these CVs.`);
    }
  }

  for (const cmd of REQUIRED_COMMANDS) {
    if (!new RegExp(cmd).test(content)) {
      issues.push(`Missing command: ${cmd}`);
    }
  }

  // Comments and \verb are not code: `% \resumeAwardHeading is unavailable`
  // neither calls the command nor defines it. A name that only sits inside a
  // \iffalse branch or an unused macro body is not a call either — and a call
  // an invoked macro makes still counts.
  if (callsTexCommand(content, AWARD_HEADING_COMMAND)
      && !definesTexCommand(content, AWARD_HEADING_COMMAND)) {
    issues.push(`Missing command definition: \\${AWARD_HEADING_COMMAND}`);
  }

  const unresolvedMatch = content.match(/\{\{[A-Z_]+\}\}/g);
  if (unresolvedMatch) {
    issues.push(`Unresolved placeholders: ${[...new Set(unresolvedMatch)].join(', ')}`);
  }

  const lines = content.split('\n');
  for (const line of lines) {
    if (/\\resumeItem\{/.test(line)) resumeItemCount++;
    if (/\\resumeSubheading(?!Continue)/.test(line)) subheadingCount++;
    if (/\\resumeProjectHeading/.test(line)) projectHeadingCount++;
  }

  if (!content.includes('\\pdfgentounicode=1')) {
    issues.push('Missing \\pdfgentounicode=1 (ATS compatibility)');
  }

  return {
    issues,
    counts: {
      resumeItems: resumeItemCount,
      subheadings: subheadingCount,
      projectHeadings: projectHeadingCount,
    },
  };
}

/**
 * @param {string} absPath
 * @param {string} content
 * @param {string|null} outputPath
 * @param {boolean} compileOnly
 * @param {{resourceDir?: string|null}} [opts] - resourceDir: a folder the
 *   engine also searches, so relative \documentclass, \input and image paths
 *   resolve as they do for the user's own file (--layout-base). Nothing is
 *   written there: the snapshot and every output stay in the input's folder.
 * @returns {Promise<object>}
 */
export async function compileLatexFile(absPath, content, outputPath, compileOnly, { resourceDir = null } = {}) {
  const engine = resolveLatexEngine();
  const { issues, counts } = validateLatexContent(content, compileOnly, engine);
  const fileInfo = await stat(absPath);
  const sizeKB = (fileInfo.size / 1024).toFixed(1);

  const report = {
    file: basename(absPath),
    path: absPath,
    sizeKB: parseFloat(sizeKB),
    counts,
    issues,
    valid: issues.length === 0,
    compileOnly,
  };

  if (issues.length > 0) {
    return report;
  }

  const texDir = dirname(absPath);
  const texBase = basename(absPath, '.tex');
  const defaultPdf = join(texDir, `${texBase}.pdf`);
  const targetPdf = outputPath ? resolve(outputPath) : defaultPdf;

  if (!engine) {
    report.compiled = false;
    report.compileError = `No LaTeX engine found. Run \`${INSTALL_HINT}\` (downloads tectonic once, ~10-22 MB) or install tectonic/pdflatex yourself.`;
    report.installHint = INSTALL_HINT;
    return report;
  }

  const targetStat = lstatSync(targetPdf, { throwIfNoEntry: false });
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    report.compiled = false;
    report.postCompileError = `Failed to finalize PDF: refusing to overwrite ${targetStat.isSymbolicLink() ? 'symbolic link' : 'non-regular file'} at ${targetPdf}`;
    return report;
  }

  const targetDir = dirname(targetPdf);
  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }

  report.engine = engine;

  // Compile a private snapshot of the checked content on every engine. The
  // fact check read `content`; reopening absPath lets a concurrent rebuild
  // replace it between the check and the engine's passes (pdfLaTeX reads its
  // input twice), so a passed verdict would not pin what gets compiled.
  const patched = engine === 'tectonic'
    ? content
      .replace(/\\pdfgentounicode\s*=\s*\d+/g, '')
      .replace(/\\input\{glyphtounicode\}/g, '')
    : content;
  const suffix = engine === 'tectonic' ? '_tectonic' : '_pdflatex';
  const compilePath = join(texDir, `${texBase}.${suffix}.${process.pid}.${randomUUID()}.tex`);
  // pdfLaTeX looks up relative files from its working directory; Tectonic
  // from the input's folder and any -Z search-path.
  const engineCwd = resourceDir || texDir;
  await writeFile(compilePath, patched, { encoding: 'utf-8', flag: 'wx' });

  const compileBase = basename(compilePath, '.tex');
  try {
    if (engine === 'tectonic') {
      const searchPath = resourceDir ? ['-Z', `search-path=${resourceDir}`] : [];
      execFileSync(resolvedEngineBin || 'tectonic', [...searchPath, '--outdir', texDir, compilePath], {
        cwd: engineCwd,
        stdio: 'pipe',
        timeout: COMPILE_TIMEOUT_MS,
      });
    } else {
      const pdflatexArgs = [
        '-no-shell-escape',
        '-interaction=nonstopmode',
        '-halt-on-error',
        `-output-directory=${texDir}`,
        compilePath,
      ];
      execFileSync('pdflatex', pdflatexArgs, { cwd: engineCwd, stdio: 'pipe', timeout: COMPILE_TIMEOUT_MS });
      execFileSync('pdflatex', pdflatexArgs, { cwd: engineCwd, stdio: 'pipe', timeout: COMPILE_TIMEOUT_MS });
    }

    report.compiled = true;
  } catch (err) {
    const candidateLogs = [join(texDir, `${compileBase}.log`), join(texDir, `${texBase}.log`)];
    let latexError = err.message;
    for (const logPath of candidateLogs) {
      try {
        const log = await readFile(logPath, 'utf-8');
        const errorLines = log.split('\n').filter(l => l.startsWith('!'));
        if (errorLines.length > 0) {
          latexError = errorLines.join('\n');
          break;
        }
      } catch { /* no log */ }
    }

    report.compiled = false;
    report.compileError = latexError;
  } finally {
    // The patched copy and its intermediate logs belong only to this compile;
    // leave neither behind on failure.
    await rm(compilePath, { force: true }).catch(() => {});
    if (!report.compiled) {
      for (const ext of ['.aux', '.log', '.out', '.fls', '.fdb_latexmk', '.synctex.gz', '.pdf']) {
        await rm(join(texDir, `${compileBase}${ext}`), { force: true }).catch(() => {});
      }
    }
  }

  if (report.compiled) {
    const compiledPdf = join(texDir, `${compileBase}.pdf`);
    let stagedPdf = null;
    let finalized = false;

    try {
      const compiledStat = lstatSync(compiledPdf, { throwIfNoEntry: false });
      if (!compiledStat || compiledStat.isSymbolicLink() || !compiledStat.isFile()) {
        throw new Error(`compiled PDF at ${compiledPdf} is missing or not a regular file`);
      }
      const preRenameStat = lstatSync(targetPdf, { throwIfNoEntry: false });
      if (preRenameStat && (preRenameStat.isSymbolicLink() || !preRenameStat.isFile())) {
        throw new Error(`refusing to overwrite ${preRenameStat.isSymbolicLink() ? 'symbolic link' : 'non-regular file'} at ${targetPdf}`);
      }
      if (preRenameStat) {
        accessSync(targetPdf, fsConstants.W_OK);
      }
      stagedPdf = join(targetDir, `.${basename(targetPdf)}.part.${process.pid}.${randomUUID()}`);
      await copyFile(compiledPdf, stagedPdf);
      renameSyncWithRetry(stagedPdf, targetPdf);
      stagedPdf = null;
      finalized = true;
      if (resolve(compiledPdf) !== resolve(targetPdf)) {
        await rm(compiledPdf, { force: true }).catch(() => {});
      }

      const pdfStat = await stat(targetPdf);
      report.pdf = {
        path: targetPdf,
        sizeKB: parseFloat((pdfStat.size / 1024).toFixed(1)),
      };
    } catch (err) {
      // The engine ran, but there is no PDF at the target, so the run failed.
      report.compiled = false;
      report.postCompileError = `Failed to finalize PDF: ${err.message}`;
    } finally {
      if (stagedPdf) {
        await rm(stagedPdf, { force: true }).catch(() => {});
      }
      // Both engines compile a uniquely named snapshot: a pdfLaTeX finalize
      // failure leaves a temporary PDF that no retry would reclaim either.
      if (!finalized && resolve(compiledPdf) !== resolve(targetPdf)) {
        await rm(compiledPdf, { force: true }).catch(() => {});
      }
    }

    const auxExts = ['.aux', '.log', '.out', '.fls', '.fdb_latexmk', '.synctex.gz'];
    for (const ext of auxExts) {
      await rm(join(texDir, `${compileBase}${ext}`), { force: true }).catch(() => {});
    }
  }

  return report;
}

/**
 * Run the CV fact gate on a .tex document before it is compiled (#5348).
 *
 * The latex and latex-tex modes hand the user a CV as sendable as the one
 * pdf mode renders, and until this ran here neither path checked it at all:
 * generate-pdf.mjs gates in code, this compiler did not. Same condition as
 * generate-pdf: no cv.md in the data root means there is nothing to check
 * against, so the gate is skipped rather than failing every claim.
 *
 * @param {string} content - the .tex source
 * @param {{root?: string, extraSources?: string[], label?: string}} [options]
 *   extraSources: further evidence files, such as the user's own source .tex in
 *   latex-tex mode, which is user-authored and may hold facts cv.md lacks.
 * @returns {Promise<{verdict: 'pass'|'warn'|'block'|'skipped', reason?: string, result?: object}>}
 */
export async function runLatexFactGate(content, { root = getCareerOpsRoot(), extraSources = [], label, allowAsk = [] } = {}) {
  const cvPath = join(root, 'cv.md');
  if (!existsSync(cvPath)) return allowAsk.length
    ? { verdict: 'block', reason: `--allow-ask requires cv.md in ${root} so approval can be checked` }
    : { verdict: 'skipped', reason: `no cv.md in ${root}` };
  // Imported lazily, as generate-pdf.mjs does: a test that copies this script
  // alone into a temp workspace has no cv.md and never reaches the import.
  const { assertFacts, stripMarkup } = await import('./verify-cv-facts.mjs');
  const { voiceIssues, voiceTellMessage, voiceDashWarning, candidateOwnWords } = await import('./cv-voice.mjs');
  // An explicit --source that does not exist is a mistyped path, not an empty
  // source. Read as empty, it would leave the claims it was passed to back
  // unsupported and blame the CV instead of the path.
  const extraPaths = extraSources.map(p => resolve(p));
  const missing = extraPaths.filter(p => !existsSync(p));
  if (missing.length) return { verdict: 'block', reason: `--source file not found: ${missing.join(', ')}` };
  const sourcePaths = [cvPath, join(root, 'article-digest.md'), ...extraPaths];
  // The voice check allows wording the candidate wrote: cv.md, any --source
  // file, voice-dna.md, and the cv-facts allow lists. article-digest.md
  // backs facts, not phrasing.
  // Strip each file on its own. Joined first, one \begin{document} in a
  // --source .tex file drops the cv.md lines that came before it.
  let voiceSource = '';
  for (const sourcePath of [cvPath, ...extraPaths]) {
    const source = await readFile(sourcePath, 'utf-8');
    voiceSource += `\n${stripMarkup(source, { keepLineBreaks: true })}`;
  }
  voiceSource += `\n${candidateOwnWords(root)}`;
  const voiceIssuesFound = voiceIssues(content, voiceSource);
  const voiceError = voiceTellMessage(voiceIssuesFound, label);
  if (voiceError) return { verdict: 'block', reason: voiceError };
  const voiceWarning = voiceDashWarning(voiceIssuesFound, label);
  try {
    const result = assertFacts(content, { sourcePaths, configPath: join(root, 'config', 'cv-facts.json'), label, allowAsk });
    if (result.verdict === 'block' || !voiceWarning) return { verdict: result.verdict, result };
    return { verdict: 'warn', result, reason: voiceWarning, voiceWarning };
  } catch (err) {
    return { verdict: 'block', reason: err.message };
  }
}

// ── CLI flags + help ──────────────────────────────────────

const KNOWN_FLAGS = ['--compile-only', '--skip-fact-check', '--source', '--layout-base', '--allow-ask', '--help', '-h'];
const VALUE_FLAGS = ['--source', '--layout-base', '--allow-ask'];

const USAGE = `Usage:
  node generate-latex.mjs <input.tex> [output.pdf]                 # fact-check, validate career-ops template structure, then compile
  node generate-latex.mjs <input.tex> [output.pdf] --compile-only  # skip template validation; compile any user-owned .tex (latex-tex mode)
  node generate-latex.mjs <input.tex> [output.pdf] --source <path> # add a fact-gate source (repeatable), e.g. the user's own .tex
  node generate-latex.mjs <input.tex> [output.pdf] --skip-fact-check
  node generate-latex.mjs <input.tex> [output.pdf] --compile-only --layout-base <source.tex>
                                                                   # input is an edited copy of a user .tex latex-tex cannot extract; blocks on a changed preamble
  node generate-latex.mjs <input.tex> [output.pdf] --allow-ask <id> # approve one ask-first entry for this document (repeatable)
  node generate-latex.mjs --help|-h                                # print this usage block and exit

The fact gate runs when the data root has a cv.md; a blocked document is not compiled.
--allow-ask requires cv.md and cannot be combined with --skip-fact-check.
Requires a repo-local tectonic (${INSTALL_HINT}) or tectonic/pdflatex on PATH.`;

/**
 * Split argv into positionals, --source values and boolean flags.
 *
 * @param {string[]} rawArgs
 * @returns {{positionals: string[], sources: string[], layoutBases: string[], compileOnly: boolean, skipFactCheck: boolean}}
 */
export function parseLatexArgs(rawArgs) {
  const positionals = [];
  const sources = [];
  const layoutBases = [];
  const allowAsk = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === '--allow-ask') {
      if (rawArgs[i + 1] !== undefined) allowAsk.push(rawArgs[++i]);
    } else if (arg.startsWith('--allow-ask=')) {
      allowAsk.push(arg.slice('--allow-ask='.length));
    } else if (arg === '--source') {
      if (rawArgs[i + 1] !== undefined) sources.push(rawArgs[++i]);
    } else if (arg.startsWith('--source=')) {
      sources.push(arg.slice('--source='.length));
    } else if (arg === '--layout-base') {
      if (rawArgs[i + 1] !== undefined) layoutBases.push(rawArgs[++i]);
    } else if (arg.startsWith('--layout-base=')) {
      layoutBases.push(arg.slice('--layout-base='.length));
    } else if (arg !== '--compile-only' && arg !== '--skip-fact-check') {
      positionals.push(arg);
    }
  }
  return {
    positionals,
    sources,
    layoutBases,
    allowAsk,
    compileOnly: rawArgs.includes('--compile-only'),
    skipFactCheck: rawArgs.includes('--skip-fact-check'),
  };
}

async function main() {
  const rawArgs = process.argv.slice(2);

  // Before the positional reads below: every argv token that is not
  // --compile-only is consumed as a PATH, so an unrecognized flag does not
  // fall through to a default, it silently becomes a filename. `--help`
  // landed in args[0] and was resolved as the input .tex ("Error reading
  // /…/--help: ENOENT"), and a mistyped `--compileonly` landed in args[1]
  // as the OUTPUT path while template validation it meant to skip ran anyway.
  // This is the defect lib/cli-flags.mjs was written for; see its header.
  validateFlags(rawArgs, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

  const { positionals, sources, layoutBases, allowAsk, compileOnly, skipFactCheck } = parseLatexArgs(rawArgs);
  if (allowAsk.some(id => !id.trim())) {
    console.error('Error: --allow-ask requires a non-empty entry id.');
    process.exit(1);
  }
  if (allowAsk.length && skipFactCheck) {
    console.error('Error: --allow-ask cannot be combined with --skip-fact-check.');
    process.exit(1);
  }
  if (sources.some(s => !s || !s.trim())) {
    console.error('Error: --source requires a non-empty file path.');
    console.error(USAGE);
    process.exit(1);
  }
  if (layoutBases.length > 1 || layoutBases.some(s => !s || !s.trim())) {
    console.error('Error: --layout-base takes one non-empty file path.');
    console.error(USAGE);
    process.exit(1);
  }
  const layoutBase = layoutBases[0] ? resolve(layoutBases[0]) : null;
  if (positionals.length > 2) {
    console.error(`Error: unexpected argument(s): ${positionals.slice(2).join(', ')}`);
    console.error(USAGE);
    process.exit(1);
  }
  const inputPath = positionals[0];
  const outputPath = positionals[1];

  if (!inputPath) {
    console.error(USAGE);
    process.exit(1);
  }

  const absPath = resolve(inputPath);
  const inputLstat = lstatSync(absPath, { throwIfNoEntry: false });
  if (inputLstat && inputLstat.isDirectory()) {
    console.error(`Error: input path is a directory: ${absPath}`);
    process.exit(1);
  }
  let content;
  try {
    content = await readFile(absPath, 'utf-8');
  } catch (err) {
    console.error(`Error reading ${absPath}: ${err.message}`);
    process.exit(1);
  }

  // Before the fact gate: an edit that broke the user's layout is not worth
  // fact-checking, and nothing is compiled either way.
  let layoutCheck = null;
  let layoutSnapshotDir = null;
  let layoutSnapshot = null;
  const dropSnapshot = () => { if (layoutSnapshotDir) rmSync(layoutSnapshotDir, { recursive: true, force: true }); };
  process.on('exit', dropSnapshot);
  if (layoutBase) {
    let baseContent;
    try {
      baseContent = await readFile(layoutBase, 'utf-8');
    } catch (err) {
      console.error(`Error reading --layout-base ${layoutBase}: ${err.message}`);
      process.exit(1);
    }
    layoutCheck = checkLayoutEdit(baseContent, content);
    // The fact gate reads its sources from disk. Hand it the revision the
    // layout check just approved, not a second read of a file the user may be
    // saving meanwhile.
    layoutSnapshotDir = mkdtempSync(join(tmpdir(), 'career-ops-layout-base-'));
    layoutSnapshot = join(layoutSnapshotDir, basename(layoutBase));
    await writeFile(layoutSnapshot, baseContent, 'utf-8');
    // A cancelled run would skip 'exit'-time cleanup and leave a full copy of
    // the CV in the temp folder. Exit with the shell's 128+N signal status.
    for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15]]) {
      process.once(signal, () => { dropSnapshot(); process.exit(128 + number); });
    }
    for (const warning of layoutCheck.warnings) console.error(`⚠️  ${warning}`);
    if (!layoutCheck.valid) {
      for (const error of layoutCheck.errors) console.error(error);
      console.log(JSON.stringify({
        file: basename(absPath),
        path: absPath,
        issues: layoutCheck.errors,
        valid: false,
        compileOnly,
        compiled: false,
        layoutCheck: { verdict: 'block', errors: layoutCheck.errors, warnings: layoutCheck.warnings },
      }, null, 2));
      process.exit(1);
    }
  }

  // The layout base is user-authored, so it is evidence like any --source.
  const extraSources = layoutSnapshot ? [...sources.filter(s => resolve(s) !== layoutBase), layoutSnapshot] : sources;
  const factCheck = skipFactCheck
    ? { verdict: 'skipped', reason: '--skip-fact-check' }
    : await runLatexFactGate(content, { extraSources, label: basename(absPath), allowAsk });
  if (factCheck.verdict === 'block') {
    // Nothing is compiled. A fact gate that let the PDF through and reported
    // afterwards would leave the sendable artifact on disk.
    console.error(factCheck.reason);
    console.log(JSON.stringify({
      file: basename(absPath),
      path: absPath,
      issues: [factCheck.reason],
      valid: false,
      compileOnly,
      compiled: false,
      factCheck: { verdict: 'block', reason: factCheck.reason },
    }, null, 2));
    process.exit(1);
  }
  if (factCheck.result?.configMissing) {
    console.error('⚠️  No config/cv-facts.json — forbidden/advisory phrase checks did not run.');
  }
  if (factCheck.voiceWarning) console.error(`⚠️  ${factCheck.voiceWarning}`);
  if (factCheck.verdict === 'warn' && factCheck.result) {
    const { printFactWarnings } = await import('./verify-cv-facts.mjs');
    console.error(`⚠️  CV fact check warning: ${basename(absPath)}`);
    printFactWarnings(factCheck.result, console.error);
  }

  const report = await compileLatexFile(absPath, content, outputPath || null, compileOnly,
    { resourceDir: layoutBase ? dirname(layoutBase) : null });
  report.factCheck = {
    verdict: factCheck.verdict,
    ...(factCheck.reason ? { reason: factCheck.reason } : {}),
    ...(factCheck.result ? { configMissing: factCheck.result.configMissing } : {}),
  };
  if (layoutCheck) {
    report.layoutCheck = { verdict: layoutCheck.warnings.length ? 'warn' : 'pass', warnings: layoutCheck.warnings };
  }
  console.log(JSON.stringify(report, null, 2));
  if (report.postCompileError) console.error(report.postCompileError);
  process.exit(report.compiled ? 0 : 1);
}

if (isMainModule(import.meta.url)) {
  main();
}
