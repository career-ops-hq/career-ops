/**
 * eval-mode-files.mjs — which mode files an evaluation reads for a profile.
 *
 * The one owner of `language.modes_dir` resolution. Every evaluation engine
 * (gemini-eval, batch-evaluate-gemini, ollama-eval, openai-eval,
 * openrouter-runner) and the web dashboard ask this module, so the same profile
 * scores the same posting under the same market rules whichever engine runs.
 * Turbopack cannot import this file from web/, so
 * web/src/lib/core/eval-mode-files.mjs is a byte copy. Edit this file, then
 * copy it; tests/eval-mode-files.test.mjs fails when they drift.
 *
 * Layering follows modes/_markets.md: the English canon comes first, then each
 * declared market's layer on top of it.
 *
 *   sharedFiles      modes/_shared.md, then `<market>/_shared.md` for every
 *                    declared market, primary first.
 *   evaluationFiles  modes/oferta.md, then the primary market's evaluation mode.
 *                    A market file cites the canonical gates and scoring bands,
 *                    so it never replaces modes/oferta.md.
 *
 * A market set is `modes/<name>/` holding `_shared.md` and exactly one
 * evaluation mode: the one markdown file, not `_`-prefixed and not README.md,
 * whose title line states its block range (A-F, A-G or A-H; ASCII or
 * typographic dash). Discovery reads the directory, so a new market or a
 * renamed mode file needs no edit here.
 *
 * A declared entry that is not a market set is skipped with a warning. An
 * unusable primary falls back to the English default; a later entry is never
 * promoted into the primary slot (modes/_markets.md, "Multiple simultaneous
 * target markets").
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

export const BASE_MODES_DIR = 'modes';
export const CANONICAL_SHARED_FILE = 'modes/_shared.md';
export const CANONICAL_EVAL_MODE_FILE = 'modes/oferta.md';

/** Separates the canonical text from a market layer in an assembled prompt. */
export const MARKET_CONTEXT_MARK = '\n\n--- MARKET CONTEXT (canonical scoring rules still apply) ---\n';

/** `modes` or one directory below it; the value is read as a path and quoted into prompts. */
const MODES_DIR_RE = /^modes(?:\/[A-Za-z0-9_-]+)?$/;
/** The block range a title states ("A-G", "A–H"), not those letters inside a word ("DATA-FLOW", "A-FÖRMIG"). */
const EVAL_MODE_TITLE_RE = /(?<![\p{L}\p{N}])A[-\u2010-\u2015][F-H](?![\p{L}\p{N}])/u;

/**
 * @param {unknown} value - One raw `language.modes_dir` entry.
 * @returns {string|null} the entry as `modes` or `modes/<name>`, or null when it is no such path.
 */
function normalizeModesDir(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = posix.normalize(value.trim().replaceAll('\\', '/')).replace(/\/+$/, '');
  return MODES_DIR_RE.test(normalized) ? normalized : null;
}

/** @param {string} path */
function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} codeRoot
 * @param {string} dir - `modes/<name>`.
 * @returns {string[]} the evaluation-mode filenames in that directory.
 */
function evaluationModeNames(codeRoot, dir) {
  let names;
  try {
    names = readdirSync(join(codeRoot, dir));
  } catch {
    return [];
  }
  return names.sort().filter((name) => {
    if (!name.endsWith('.md') || name.startsWith('_') || name === 'README.md') return false;
    try {
      const title = readFileSync(join(codeRoot, dir, name), 'utf8').replace(/^\uFEFF/, '').split('\n', 1)[0];
      return EVAL_MODE_TITLE_RE.test(title);
    } catch {
      return false;
    }
  });
}

/**
 * @param {string} codeRoot
 * @param {unknown} value - One raw `language.modes_dir` entry.
 * @returns {{dir: string, evalModeFile: string}|{warning: string}}
 */
function resolveMarket(codeRoot, value) {
  const dir = normalizeModesDir(value);
  if (dir === null) return { warning: `modes_dir ${JSON.stringify(value)} is not "modes" or a directory directly under modes/; skipping` };
  if (dir === BASE_MODES_DIR) return { dir, evalModeFile: CANONICAL_EVAL_MODE_FILE };
  if (!existsSync(join(codeRoot, dir))) return { warning: `modes_dir "${dir}" not found; skipping` };
  if (!isFile(join(codeRoot, dir, '_shared.md'))) return { warning: `modes_dir "${dir}" has no _shared.md, so it is not a market set; skipping` };
  const names = evaluationModeNames(codeRoot, dir);
  if (names.length !== 1) {
    return { warning: `modes_dir "${dir}" has ${names.length ? `${names.length} evaluation modes (${names.join(', ')})` : 'no evaluation mode'}; expected exactly one; skipping` };
  }
  return { dir, evalModeFile: `${dir}/${names[0]}` };
}

/**
 * Resolve `language.modes_dir` to the mode files an evaluation reads.
 *
 * @param {string} codeRoot - The checkout that holds `modes/`.
 * @param {unknown} modesDir - `language.modes_dir` as parsed: absent, a string, or a list.
 * @returns {{
 *   markets: string[],
 *   evalModeFile: string,
 *   sharedFiles: string[],
 *   evaluationFiles: string[],
 *   warnings: string[],
 * }} `markets` is every usable declared market, primary first (`["modes"]` by
 *   default). `evalModeFile` is the primary market's evaluation mode. Paths are
 *   relative to `codeRoot` with `/` separators.
 */
export function resolveEvalModeFiles(codeRoot, modesDir) {
  const declared = modesDir === undefined || modesDir === null || modesDir === '' ? [] : Array.isArray(modesDir) ? modesDir : [modesDir];
  const warnings = [];
  const resolved = declared.map((value) => {
    const market = resolveMarket(codeRoot, value);
    if ('warning' in market) warnings.push(market.warning);
    return 'warning' in market ? null : market;
  });
  const [primary, ...rest] = resolved;
  const head = primary ?? { dir: BASE_MODES_DIR, evalModeFile: CANONICAL_EVAL_MODE_FILE };
  const markets = [head.dir];
  for (const market of rest) {
    if (market && !markets.includes(market.dir)) markets.push(market.dir);
  }
  const layers = markets.filter((dir) => dir !== BASE_MODES_DIR);
  return {
    markets,
    evalModeFile: head.evalModeFile,
    sharedFiles: [CANONICAL_SHARED_FILE, ...layers.map((dir) => `${dir}/_shared.md`)],
    evaluationFiles: head.evalModeFile === CANONICAL_EVAL_MODE_FILE
      ? [CANONICAL_EVAL_MODE_FILE]
      : [CANONICAL_EVAL_MODE_FILE, head.evalModeFile],
    warnings,
  };
}

/**
 * Assemble the mode text an engine without file tools inlines into its prompt.
 *
 * @param {ReturnType<typeof resolveEvalModeFiles>} files
 * @param {(rel: string) => string} readText - Reads one `codeRoot`-relative file.
 * @returns {{sharedContent: string, evaluationContent: string}}
 */
export function assembleEvalModeText(files, readText) {
  const layered = (paths) => paths
    .map((rel, i) => (i === 0 ? readText(rel) : `${MARKET_CONTEXT_MARK}[${rel}]\n${readText(rel)}`))
    .join('');
  return { sharedContent: layered(files.sharedFiles), evaluationContent: layered(files.evaluationFiles) };
}

/**
 * One line naming the files, in prompt order, for an engine's log. The parity
 * test reads it from every engine.
 *
 * @param {ReturnType<typeof resolveEvalModeFiles>} files
 */
export function describeEvalModeFiles(files) {
  return `${files.sharedFiles.join(', ')} | ${files.evaluationFiles.join(', ')}`;
}
