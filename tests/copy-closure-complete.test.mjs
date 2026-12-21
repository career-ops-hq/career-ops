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
// Run:  node test-all.mjs --only copy-closure-complete
//       (this file reports through pass/fail and exits 0 on its own; the
//       runner reads those counters and exits 1 when one failed)

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';
import { listTree } from '../lib/walk-tree.mjs';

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

/**
 * Join the lines of a static import or export declaration, so a clause wrapped
 * over several lines reads as the one statement it is (#8903 review).
 */
function joinDeclarations(src) {
  const lines = src.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    // Only a declaration is joined: `export function`, `export const` and
    // `export class` open an implementation, and appending the next import to
    // their text (which can hold quoted strings) made IMPORT_SPECIFIER read a
    // dependency that was never declared (#8903 review).
    const declaration = /^[ \t]*import\b/.test(line)
      || /^[ \t]*export\b(?![ \t]*(?:default|async|function|const|let|var|class)\b)/.test(line);
    if (declaration) {
      // A declaration is complete once it ends with a quoted specifier
      // (`from './x.mjs'`, or a bare `import './x.mjs'`) or a semicolon. A
      // trailing comment is not part of it: without dropping the comment the
      // next line was appended to a complete declaration and the anchored
      // import pattern then read only the first specifier (#8903 review).
      line = stripComments(line);
      // A declaration also ends at a semicolon: a local `export { a };` has no
      // quoted specifier, and joining the next line onto it left a following
      // `import './side.mjs';` off a line start, so the side-effect import was
      // never read (CodeRabbit on #8903).
      while (!/(['"][^'"]*['"]|;)\s*$/.test(line) && i + 1 < lines.length) {
        i += 1;
        line = `${line} ${stripComments(lines[i]).trim()}`;
      }
    }
    out.push(line);
  }
  return out.join('\n');
}

/** Repo-relative path of an absolute one. */
const rel = (abs) => abs.slice(ROOT.length + 1).split('\\').join('/');

/** Static relative imports of one repo file, as repo-relative paths that exist. */
function importsOf(file) {
  const abs = join(ROOT, file);
  if (!existsSync(abs)) return [];
  const src = joinDeclarations(readFileSync(abs, 'utf8'));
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

/**
 * Drop `//` and block comments so a path quoted in prose, or an entry commented
 * out whole, is not read as code (#8903 review).
 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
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
  // An object of lists read through a loop variable (`CLOSURE[script]`) builds
  // one sandbox per key, so each list has to cover its own closure: a module
  // dropped from one list stays hidden while another list still names it
  // (#8903). The lists are returned apart and checked one at a time.
  if (decl[1] === '{') {
    const lists = objectListBodies(body.slice(1, -1))
      .map((list) => toRepoPaths(rawLiterals(list), loopBody))
      .filter((list) => list.length > 0);
    return lists.length > 0 ? lists : null;
  }
  return toRepoPaths(rawLiterals(body), loopBody);
}

/** Each array literal sitting directly inside an object literal body. */
function objectListBodies(body) {
  const lists = [];
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '[' || ch === '{') {
      if (depth === 0 && ch === '[') {
        const inner = bracketBody(body, i);
        if (inner) {
          lists.push(inner);
          i += inner.length - 1;
          continue;
        }
      }
      depth += 1;
    } else if (ch === ']' || ch === '}') depth -= 1;
  }
  return lists;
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
    if (!entries || entries.length === 0) continue;
    if (Array.isArray(entries[0])) {
      // One list per key, each in its own sandbox (#8903).
      entries.forEach((list, i) => loops.push({ iterable: `${m[2].trim()} [${i + 1}]`, entries: list, split: true }));
    } else {
      loops.push({ iterable: m[2].trim(), entries });
    }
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
function copyGroups(src) {
  const hand = new Set();
  for (const m of src.matchAll(/copyFileSync\(\s*join\(\s*ROOT\s*,\s*['"]([^'"]+)['"]\s*\)/g)) hand.add(m[1]);
  for (const m of src.matchAll(/copyFileSync\(\s*join\(\s*ROOT\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g)) {
    hand.add(`${m[1]}/${m[2]}`);
  }
  // Plain lists in one suite usually fill one sandbox between them, so they stay
  // together. A list read through a loop variable (`CLOSURE[script]`) fills a
  // sandbox of its own, so each one is checked on its own: a module dropped from
  // one list used to stay hidden behind a sibling list that still named it
  // (#8903). The hand-written copies join every group: they are short and
  // shared, and counting one twice can only hide a missing import, never invent
  // one.
  const union = new Set(hand);
  const separate = [];
  for (const loop of copyLoops(src)) {
    if (loop.split) separate.push(new Set([...loop.entries, ...hand]));
    else for (const entry of loop.entries) union.add(entry);
  }
  const groups = union.size > 0 ? [{ label: 'its copy lists', files: union }] : [];
  for (const files of separate) groups.push({ label: 'one of its per-key copy lists', files });
  if (groups.length === 0) groups.push({ label: 'hand-written copies', files: new Set(hand) });
  return groups;
}

/**
 * Directories a suite copies wholesale, including through a loop variable
 * (`for (const d of ['lib']) cpSync(join(ROOT, d), ...)`). A copy of the whole
 * directory carries its own closure, so nothing inside it can be missing. The
 * source has to be the directory itself and the call has to be recursive: a loop
 * that copies three named files out of `batch/` is not a copy of `batch/`, and
 * treating it as one hides a missing module (#8903 review).
 */
function copiedDirs(src) {
  const dirs = [];
  for (const m of src.matchAll(/cpSync\s*\(/g)) {
    const call = bracketBody(src, m.index + m[0].length - 1, '(', ')');
    if (!call || !/recursive\s*:\s*true/.test(call)) continue;
    const arg = /join\(\s*ROOT\s*,\s*['"]([^'"]+)['"]\s*\)/.exec(call);
    if (arg && existsSync(join(ROOT, arg[1]))) dirs.push(arg[1]);
  }
  for (const m of src.matchAll(/for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+\[([^\]]*)\]\s*\)([^;{]*)/g)) {
    const [, varName, list, stmt] = m;
    const cp = /cpSync\s*\(/.exec(stmt);
    if (!cp || !new RegExp(`join\\(\\s*ROOT\\s*,\\s*${varName}\\s*\\)`).test(stmt)) continue;
    const open = m.index + m[0].length - stmt.length + cp.index + cp[0].length - 1;
    const call = bracketBody(src, open, '(', ')');
    if (!call || !/recursive\s*:\s*true/.test(call)) continue;
    for (const m2 of list.matchAll(DIR_LITERAL)) if (existsSync(join(ROOT, m2[1]))) dirs.push(m2[1]);
  }
  return dirs;
}

/** Every suite under `tests/`, at any depth, the way the runner discovers them. */
function testSuites(dir) {
  // The walk goes through lib/walk-tree.mjs: a hand-rolled recursion here tripped
  // the ban in tests/walk-tree.test.mjs, which keeps every descent on the
  // nested-checkout guard (#3818).
  return listTree(dir, { match: /\.test\.mjs$/ }).map(rel).sort();
}

const suites = testSuites(TESTS_DIR);
let checkedSuites = 0;
let checkedModules = 0;

for (const suite of suites) {
  const src = readFileSync(join(ROOT, suite), 'utf8');
  if (!COPY_CALL.test(src)) continue;
  // A copy call commented out is not a copy: counting it exempted the missing
  // dependencies of a module the suite does not copy at all (#8903 review).
  const wholeDirs = copiedDirs(stripComments(src));
  let suiteModules = 0;
  let failed = false;
  for (const group of copyGroups(stripComments(src))) {
    const modules = [...group.files].filter((file) => file.endsWith('.mjs') && existsSync(join(ROOT, file)));
    if (modules.length === 0) continue;
    suiteModules += modules.length;
    const { members, parents } = closureOf(modules);
    const missing = [...members].filter((file) => {
      if (group.files.has(file)) return false;
      return !wholeDirs.some((dir) => file === dir || file.startsWith(`${dir}/`));
    });
    for (const file of missing.sort()) {
      failed = true;
      const importer = parents.get(file);
      const where = group.label === 'hand-written copies' || group.label === 'its copy lists' ? '' : ` in ${group.label}`;
      fail(`${suite} copies ${modules.length} modules${where} but not ${file}${importer ? `, which ${importer} imports` : ''}`);
    }
  }
  if (suiteModules === 0) continue;
  checkedSuites += 1;
  checkedModules += suiteModules;
  if (!failed) pass(`${suite} copies the import closure of the ${suiteModules} modules it copies`);
}

// A guard that quietly stopped finding lists would pass forever, so the scan
// states what it read. The floor is deliberately below the current count: it is
// here to catch a scan that broke, not to pin an exact number.
if (checkedModules >= 40) pass(`read the copy lists of ${checkedSuites} suites (${checkedModules} modules)`);
else fail(`read only ${checkedSuites} suites and ${checkedModules} modules — the scan itself may be broken`);
