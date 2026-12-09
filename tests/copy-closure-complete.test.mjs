// tests/copy-closure-complete.test.mjs — a suite that copies repo files into a
// throwaway directory has to copy the modules those files import.
//
// Several suites build a sandbox out of a hand-picked list: `for (const file of
// CLOSURE[script]) copyFileSync(join(ROOT, file), ...)`. The list is deliberate
// — it keeps the copy small — but nothing recomputes it, so the day a copied
// module grows a relative import the sandbox cannot resolve, the child dies with
// ERR_MODULE_NOT_FOUND and the suite reports a failure that reads like a
// product bug. jd-capture.mjs importing lib/ascii-fold.mjs broke two suites that
// way, and both lists had been written to prevent exactly this.
//
// So: for every copy loop whose list can be read out of the source, resolve the
// static import closure of the listed modules and fail when a member is missing.
// A list that copies a whole directory (`cpSync(join(ROOT, 'lib'), ...)`) covers
// its closure by construction and is skipped, and a loop over a value this scan
// cannot resolve (a function parameter, a computed path) is skipped rather than
// guessed at: a guard that invents findings is worse than one that covers less.
//
// Run:  node tests/copy-closure-complete.test.mjs

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\ncopy-closure-complete — hand-picked copy lists cover their imports');

const TESTS_DIR = join(ROOT, 'tests');
// Static specifiers only. A dynamic `await import('./x.mjs')` inside a function
// is not part of what the sandbox has to contain: the suites that use one do so
// to keep a path off the hot route, and following those would fail lists that
// work.
const IMPORT_SPECIFIER = /(?:^|\n)[ \t]*(?:import|export)\s[^'"\n]*?from[ \t]*['"](\.[^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT = /(?:^|\n)[ \t]*import[ \t]*['"](\.[^'"]+)['"]/g;
const STRING_LITERAL = /['"]([A-Za-z0-9_@./-]+\.[A-Za-z0-9]+)['"]/g;
// A directory a loop joins onto a bare file name: `join(ROOT, 'lib', name)`.
const DIR_LITERAL = /['"]([A-Za-z0-9_@-]+)['"]/g;
const COPY_CALL = /\b(?:copyFileSync|cpSync)\s*\(/;
const WHOLE_DIR_COPY = /cpSync\(\s*join\(\s*ROOT\s*,\s*['"]([^'"]+)['"]/g;

/** Repo-relative path of an absolute one. */
const rel = (abs) => abs.slice(ROOT.length + 1).split('\\').join('/');

/** Static relative imports of one repo file, as repo-relative paths that exist. */
function importsOf(file) {
  const abs = join(ROOT, file);
  if (!existsSync(abs)) return [];
  const src = readFileSync(abs, 'utf8');
  const found = [];
  for (const re of [IMPORT_SPECIFIER, SIDE_EFFECT_IMPORT]) {
    for (const m of src.matchAll(re)) {
      const target = resolve(dirname(abs), m[1]);
      if (existsSync(target)) found.push(rel(target));
    }
  }
  return found;
}

/** Every module reachable from `entries` by relative import, `entries` included. */
function closureOf(entries) {
  const seen = new Set(entries);
  const stack = [...entries];
  const parents = new Map();
  while (stack.length > 0) {
    const file = stack.pop();
    for (const dep of importsOf(file)) {
      if (!seen.has(dep)) {
        seen.add(dep);
        parents.set(dep, file);
        stack.push(dep);
      }
    }
  }
  return { members: seen, parents };
}

/** The path-shaped string literals inside `text`, as written. */
function rawLiterals(text) {
  const out = [];
  for (const m of stripComments(text).matchAll(STRING_LITERAL)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** Drop `//` comments so a path or a bracket quoted in prose is not read as code. */
function stripComments(text) {
  return text.replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/**
 * Repo paths for `raws`, resolved the way the loop body writes them: a bare name
 * a suite copies as `join(ROOT, 'lib', name)` lives under `lib/`, and only the
 * body says so.
 */
function toRepoPaths(raws, body) {
  const dirs = [...new Set([...body.matchAll(DIR_LITERAL)].map((m) => m[1]))]
    .filter((literal) => existsSync(join(ROOT, literal)) && !literal.includes('.'));
  const out = [];
  for (const raw of raws) {
    if (existsSync(join(ROOT, raw))) {
      if (!out.includes(raw)) out.push(raw);
      continue;
    }
    for (const dir of dirs) {
      const candidate = `${dir}/${raw}`;
      if (existsSync(join(ROOT, candidate)) && !out.includes(candidate)) out.push(candidate);
    }
  }
  return out;
}

/** The source of the bracketed group that starts at `open` in `src`. */
function bracketBody(src, open, opener = '[', closer = ']') {
  if (src[open] !== opener) return null;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === opener) depth += 1;
    else if (src[i] === closer) {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

/**
 * The literals a `for (const x of ITERABLE)` loop iterates, when ITERABLE is a
 * list this scan can read: an array literal, a constant bound to an array, or a
 * constant bound to an object of arrays (`CLOSURE[script]`). Null otherwise.
 */
function resolveIterable(src, iterable, loopBody) {
  const trimmed = iterable.trim();
  if (trimmed.startsWith('[')) {
    const body = bracketBody(trimmed, 0) ?? '';
    // A list built from a call (`[...importClosure([...]), 'x.yml']`) maintains
    // itself; several suites define their own importClosure for exactly that.
    return stripComments(body).includes('(') ? null : toRepoPaths(rawLiterals(body), loopBody);
  }
  const name = /^([A-Za-z_$][\w$]*)/.exec(trimmed)?.[1];
  if (!name) return null;
  const decl = new RegExp(`const\\s+${name}\\s*=\\s*([\\[{])`).exec(src);
  if (!decl) return null;
  const open = decl.index + decl[0].length - 1;
  const body = decl[1] === '['
    ? bracketBody(src, open)
    : bracketBody(src, open, '{', '}');
  if (!body || stripComments(body).includes('(')) return null;
  return toRepoPaths(rawLiterals(body), loopBody);
}

/** Every copy loop in `src` whose iterable could be read. */
function copyLoops(src) {
  const loops = [];
  for (const m of src.matchAll(/for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+([^)]+)\)\s*/g)) {
    const varName = m[1];
    const after = m.index + m[0].length;
    // Braced body, or the single statement that follows on the same line
    // (`for (const file of [...]) copyFileSync(...)` is common here).
    const body = src[after] === '{'
      ? bracketBody(src, after, '{', '}')
      : src.slice(after, (() => { const end = src.indexOf('\n', after); return end === -1 ? src.length : end; })());
    if (!body || !COPY_CALL.test(body) || !new RegExp(`\\b${varName}\\b`).test(body)) continue;
    const entries = resolveIterable(src, m[2], body);
    if (entries && entries.length > 0) loops.push({ iterable: m[2].trim(), entries });
  }
  return loops;
}

/**
 * Every repo file the suite copies into its sandbox: the entries of each copy
 * loop it reads, plus every `copyFileSync(join(ROOT, 'x'), ...)` it writes out
 * by hand. Suites mix the two — a short loop for the obvious modules, then one
 * line each for the rest of the closure — so the question is what the sandbox
 * ends up holding, not what any one list says.
 */
function copiedFiles(src) {
  const copied = new Set();
  for (const loop of copyLoops(src)) for (const entry of loop.entries) copied.add(entry);
  for (const m of src.matchAll(/copyFileSync\(\s*join\(\s*ROOT\s*,\s*['"]([^'"]+)['"]\s*\)/g)) copied.add(m[1]);
  for (const m of src.matchAll(/copyFileSync\(\s*join\(\s*ROOT\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g)) {
    copied.add(`${m[1]}/${m[2]}`);
  }
  return copied;
}

/**
 * Directories a suite copies wholesale, including through a loop variable
 * (`for (const d of ['lib']) cpSync(join(ROOT, d), ...)`). A copy of the whole
 * directory carries its own closure, so nothing inside it can be missing.
 */
function copiedDirs(src) {
  const dirs = [...src.matchAll(WHOLE_DIR_COPY)].map((m) => m[1]);
  for (const m of src.matchAll(/for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+\[[^\]]*\]\s*\)[^;{]*cpSync\(\s*join\(\s*ROOT\s*,\s*\1/g)) {
    const list = /\[([^\]]*)\]/.exec(m[0])?.[1] ?? '';
    for (const m2 of list.matchAll(DIR_LITERAL)) if (existsSync(join(ROOT, m2[1]))) dirs.push(m2[1]);
  }
  return dirs;
}

const suites = readdirSync(TESTS_DIR).filter((f) => f.endsWith('.test.mjs')).sort();
let checkedSuites = 0;
let checkedModules = 0;

for (const suite of suites) {
  const src = readFileSync(join(TESTS_DIR, suite), 'utf8');
  if (!COPY_CALL.test(src)) continue;
  const copied = copiedFiles(src);
  const modules = [...copied].filter((file) => file.endsWith('.mjs') && existsSync(join(ROOT, file)));
  if (modules.length === 0) continue;
  checkedSuites += 1;
  checkedModules += modules.length;
  const wholeDirs = copiedDirs(src);
  const { members, parents } = closureOf(modules);
  const missing = [...members].filter((file) => {
    if (copied.has(file)) return false;
    return !wholeDirs.some((dir) => file === dir || file.startsWith(`${dir}/`));
  });
  if (missing.length === 0) {
    pass(`${suite} copies the import closure of the ${modules.length} modules it copies`);
    continue;
  }
  for (const file of missing.sort()) {
    const importer = parents.get(file);
    fail(`${suite} copies ${modules.length} modules but not ${file}${importer ? `, which ${importer} imports` : ''}`);
  }
}

// A guard that quietly stopped finding lists would pass forever, so the scan
// states what it read. The floor is deliberately below the current count: it is
// here to catch a scan that broke, not to pin an exact number.
if (checkedModules >= 40) pass(`read the copy lists of ${checkedSuites} suites (${checkedModules} modules)`);
else fail(`read only ${checkedSuites} suites and ${checkedModules} modules — the scan itself may be broken`);
