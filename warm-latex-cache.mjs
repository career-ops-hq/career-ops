#!/usr/bin/env node

/**
 * warm-latex-cache.mjs — prepare the LaTeX engine before the template checks (#8904)
 *
 * Usage:
 *   node warm-latex-cache.mjs           # build and compile a probe CV per template, filling the engine's cache
 *   node warm-latex-cache.mjs --check   # report what would be warmed; compiles nothing
 *   node warm-latex-cache.mjs --json    # machine-readable result
 *
 * Why this exists: tectonic downloads the TeX bundle a document needs on its
 * first compile, and generate-latex.mjs gives the engine one budget per
 * compile. A fresh cache spent that budget downloading and the job timed out
 * with the template's name on it (#8884, #8823). The fetch is the only part of
 * the LaTeX path that needs the network, so it gets its own step, its own
 * budget and its own error message; the template checks then run against the
 * cache this step filled.
 *
 * The probe payload is deliberately minimal (lib/latex-bundle.mjs): it renders
 * every section the template can carry, so the preamble's packages are all
 * fetched, but a template's wording is left to the check that reads the PDF.
 *
 * The cache lives where the engine puts it: TECTONIC_CACHE_DIR when set (CI
 * mounts a directory there), the engine's default otherwise. Warming one
 * directory and rendering from another prepares nothing, so the cache path is
 * printed either way.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir, homedir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { isMainModule } from './lib/is-main-module.mjs';
import { hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { resolveLatexEngine } from './generate-latex.mjs';
import {
  classifySetupFailure, probePayload, setupFailureAdvice, setupTimeoutMs, setupVariants,
} from './lib/latex-bundle.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const NODE = process.execPath;
const INSTALL_HINT = 'node install-latex-engine.mjs';
const BUILD_TIMEOUT_MS = 60_000;

/** Where the engine keeps its bundle cache, for the log line. */
export function cacheDirLabel(env = process.env) {
  return env.TECTONIC_CACHE_DIR || join(homedir(), '.cache', 'Tectonic');
}

function parseArgs(argv) {
  validateFlags(argv, ['--check', '--json'], 'warm-latex-cache');
  return { check: hasFlag(argv, '--check'), json: hasFlag(argv, '--json') };
}

/** Build one template variant into `dir` and compile it, returning the outcome. */
function warmVariant(variant, dir, timeoutMs) {
  const cjk = variant === 'cjk';
  const input = join(dir, `${variant}.json`);
  const tex = join(dir, `${variant}.tex`);
  const pdf = join(dir, `${variant}.pdf`);
  writeFileSync(input, JSON.stringify(probePayload()));

  const build = spawnSync(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, tex, ...(cjk ? ['--template=cjk'] : [])], {
    cwd: ROOT, encoding: 'utf-8', timeout: BUILD_TIMEOUT_MS,
  });
  if (build.status !== 0 || !existsSync(tex)) {
    return {
      variant,
      ok: false,
      kind: 'build',
      detail: (build.stderr || build.stdout || `build-cv-latex.mjs exited ${build.status}`).trim().split('\n').slice(-4).join(' / '),
    };
  }

  const started = Date.now();
  // The setup budget goes to the engine through the variable generate-latex.mjs
  // reads, so the compile path stays the one the checks use.
  const compile = spawnSync(NODE, [join(ROOT, 'generate-latex.mjs'), tex, pdf, '--skip-fact-check'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: timeoutMs + 30_000,
    env: { ...process.env, LATEX_COMPILE_TIMEOUT_MS: String(timeoutMs) },
  });
  const ms = Date.now() - started;
  let report = null;
  try { report = JSON.parse(compile.stdout); } catch { /* reported below */ }
  if (compile.status === 0 && report?.compiled) {
    const bytes = existsSync(pdf) ? readFileSync(pdf).length : 0;
    return { variant, ok: true, ms, sizeKB: Math.round(bytes / 1024) };
  }
  const output = String(report?.compileError || compile.stderr || compile.stdout || compile.error?.message || '');
  return { variant, ok: false, ms, kind: classifySetupFailure(output), detail: output.trim().split('\n').slice(-6).join('\n') };
}

function main(argv = process.argv.slice(2)) {
  const { check, json } = parseArgs(argv);
  const engine = resolveLatexEngine();
  const timeoutMs = setupTimeoutMs();
  const variants = setupVariants(engine);
  const cacheDir = cacheDirLabel();

  if (!engine || !variants.length) {
    const message = `No LaTeX engine found. Run \`${INSTALL_HINT}\` (downloads tectonic once, ~10-22 MB) or install tectonic yourself.`;
    if (json) console.log(JSON.stringify({ ok: false, engine: null, cacheDir, error: message }, null, 2));
    else console.error(`warm-latex-cache: ${message}`);
    return 1;
  }

  if (check) {
    const plan = { ok: true, check: true, engine, variants, cacheDir, timeoutMs };
    if (json) console.log(JSON.stringify(plan, null, 2));
    else console.log(`warm-latex-cache: would warm ${variants.join(', ')} with ${engine} into ${cacheDir} (budget ${Math.round(timeoutMs / 60_000)} min)`);
    return 0;
  }

  const dir = mkdtempSync(join(tmpdir(), 'latex-warm-'));
  const results = [];
  try {
    for (const variant of variants) {
      const result = warmVariant(variant, dir, timeoutMs);
      results.push(result);
      if (result.ok) {
        if (!json) console.log(`warm-latex-cache: ${variant} prepared in ${(result.ms / 1000).toFixed(1)}s (${result.sizeKB} KB PDF)`);
      } else {
        const advice = result.kind === 'build'
          ? 'The probe payload did not build. This is a repository problem, not the network: build-cv-latex.mjs failed on its own fixture.'
          : setupFailureAdvice(result.kind, { timeoutMs });
        if (!json) {
          console.error(`warm-latex-cache: ${variant} FAILED (${result.kind})\n${result.detail}\n${advice}`);
        }
        break;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const ok = results.length === variants.length && results.every(result => result.ok);
  if (json) {
    console.log(JSON.stringify({ ok, engine, variants, cacheDir, timeoutMs, results }, null, 2));
  } else if (ok) {
    console.log(`warm-latex-cache: ${cacheDir} is ready; the template checks can render from it`);
  }
  return ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(main());
}

export { main, warmVariant };
