#!/usr/bin/env node
// @ts-check
// plugin-audit.mjs — static safety scan for COMMUNITY/registry plugins (run by
// `plugins.mjs add` and by the registry-validate CI). Lives at repo ROOT (not
// under plugins/) on purpose: it must reference forbidden-API names + firewall
// phrases, and root files are not walked by test-all's plugin deny-list/firewall
// greps. Bundled plugins in plugins/ are reviewed in-tree and are NOT subject to
// this scan (apify legitimately uses its own pinned client).
//
// This is a STATIC heuristic, not containment — it raises the bar for an honest
// or lazily-malicious author and gives the reviewer a checklist. A determined
// attacker can obfuscate; the real controls are review + pinning + capability.
//
// Source is read as tokens (lib/js-lexer.mjs), never as text: comments, strings
// and regex literals cannot hide or fake a load, and specifiers and identifiers
// are checked at the value Node reads, after escapes and line continuations.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { lexJs, MAX_RUNS } from './lib/js-lexer.mjs';
import { listTree } from './lib/walk-tree.mjs';

// Built from fragments so the literal API/firewall tokens never appear verbatim
// (keeps this file clean against any future repo-wide grep).
const cp = 'child' + '_process';
const FORBIDDEN_MODULES = new Set([
  cp, 'node:' + cp, 'playwright', 'worker_threads', 'node:worker_threads',
  'vm', 'node:vm', 'node:http', 'node:https', 'node:net', 'node:dns',
  'node:dns/promises', 'node:tls', 'node:dgram', 'http', 'https', 'net', 'dns', 'tls', 'dgram',
  'node:cluster', 'node:v8', 'node:inspector', 'node:repl',
]);
// node: builtins a plugin may use (no egress, no spawn).
const ALLOWED_NODE = new Set([
  'node:crypto', 'node:url', 'node:path', 'node:buffer', 'node:util',
  'node:querystring', 'node:string_decoder', 'node:assert', 'node:events',
  'node:fs', 'node:fs/promises', 'node:os', 'node:zlib', 'node:stream',
]);

// What a computed load warns about. These name loads the audit cannot read.
const computedIssue = (what) => `computed import()/require() ${what} — deprecated: it hides what the plugin loads from this audit and from review, and can load code outside the plugin's integrity-pinned tree. A future release may make it an error unless the plugin declares the need.`;
// Findings the token scan raises, in the order they are reported.
const SCAN_ISSUES = {
  fetch: 'direct global fetch() — use ctx.fetch so the egress allowlist applies',
  xhr: 'XMLHttpRequest/WebSocket egress — use ctx.fetch',
  eval: 'eval/new Function — dynamic code execution is not allowed',
  getBuiltinModule: 'process.getBuiltinModule — loads a node builtin around the import allowlist',
  binding: 'process.binding/dlopen — native escape hatch not allowed',
};
// Reaching the Function constructor, or calling code, by a route that does not
// read as eval( or Function( . Harmless uses look the same, so these warn.
const dynamicIssue = (what) => `${what} — can reach the Function constructor or call code by a route the audit cannot follow; it warns because a harmless use looks the same. A future release may make it an error unless the plugin declares the need.`;
// What a finding becomes in a file manifest.entry never loads. The file is still
// installed, so egress says what running it by hand does.
const notLoadedIssue = (issue) => {
  if (issue === SCAN_ISSUES.fetch || issue === SCAN_ISSUES.xhr) return `${issue.split(' — ')[0]} in a file manifest.entry never loads — the engine does not run it, but running it by hand reaches the network without the list of allowed hosts`;
  return `${issue} (a warning because manifest.entry never loads this file)`;
};
const loaderHookIssue = (what) => `${what} — reaches the module loader's own hooks, which load or run files by a path the audit cannot read`;
// Extensions Node's loader runs as code. An extensionless file runs too: Node
// imports it as a module, and require() loads any extension as CommonJS.
const CODE_EXTS = new Set(['.mjs', '.js', '.cjs', '.mts', '.ts', '.cts']);
// Which files the audit READS is decided in lower case, because macOS and
// Windows resolve EVIL.MJS for ./evil.mjs. Only an exact .json is data: Node
// loads x.JSON through require() as CommonJS code, so it is read like any other.
const isCodeFile = (file) => {
  const ext = path.extname(file);
  const lower = ext.toLowerCase();
  return ext !== '.json' && (CODE_EXTS.has(lower) || lower === '.json' || ext === '');
};
const firewallRe = new RegExp('\\b(' + ['revenue', 'pricing', 'paywall', 'monetiz\\w*', 'moat'].join('|') + ')\\b', 'i');

// --- CLI args ---
const KNOWN_FLAGS = ['--help', '-h'];

const USAGE = `Usage:
  node plugin-audit.mjs <plugin-dir>
  node plugin-audit.mjs --help`;

const isP = (t, v) => t !== undefined && t.t === 'punct' && t.v === v;
const isId = (t, v) => t !== undefined && t.t === 'ident' && t.v === v;
const isStr = (t) => t !== undefined && t.t === 'string';
const isDot = (t) => isP(t, '.') || isP(t, '?.');

/**
 * The property read right after tokens[i]: `.name`, `?.name` or `['name']`.
 * `name` is null for an index the scan cannot read, undefined result for no
 * property access at all; `end` is the closing token index of that access.
 */
function memberSpanAfter(T, i) {
  let j = i + 1;
  if (isP(T[j], '?.') && isP(T[j + 1], '[')) j++;
  if (isDot(T[j])) return T[j + 1]?.t === 'ident' ? { name: T[j + 1].v, end: j + 1 } : { name: null, end: j + 1 };
  if (isP(T[j], '[')) return isStr(T[j + 1]) && isP(T[j + 2], ']') ? { name: T[j + 1].v, end: j + 2 } : { name: null, end: j };
  return undefined;
}

function memberAfter(T, i) {
  const span = memberSpanAfter(T, i);
  return span ? { name: span.name } : undefined;
}

/** Resolve property access after an identifier, unwrapping balanced parentheses like `(globalThis).fetch`. */
function memberSpanAfterExpr(T, i) {
  let left = i - 1;
  let right = i;
  while (isP(T[left], '(') && isP(T[right + 1], ')')) { left--; right++; }
  return memberSpanAfter(T, right);
}

/** The module specifier of `import <clause> from 'x'`, or undefined. T[i] is `import`. */
function importClauseSpec(T, i) {
  for (let j = i + 1; j < T.length; j++) {
    const t = T[j];
    if (t.t === 'ident') {
      if (t.v === 'from' && isStr(T[j + 1])) return T[j + 1];
      if (t.v === 'import' || t.v === 'export') return undefined;
    } else if (isP(t, '{')) {
      for (j++; j < T.length && !isP(T[j], '}'); j++) if (!(T[j].t === 'ident' || T[j].t === 'string' || isP(T[j], ','))) return undefined;
    } else if (!isP(t, '*') && !isP(t, ',')) return undefined;
  }
  return undefined;
}

/** The module specifier of `export * from 'x'` or `export { a } from 'x'`, or undefined. T[i] is `export`. */
function exportFromSpec(T, i) {
  let j = i + 1;
  if (isId(T[j], 'type')) j++;
  if (isP(T[j], '*')) {
    j++;
    if (isId(T[j], 'as')) j += 2;
  } else if (isP(T[j], '{')) {
    for (j++; j < T.length && !isP(T[j], '}'); j++) if (!(T[j].t === 'ident' || T[j].t === 'string' || isP(T[j], ','))) return undefined;
    j++;
  } else return undefined;
  return isId(T[j], 'from') && isStr(T[j + 1]) ? T[j + 1] : undefined;
}

// Is a `fetch(` call the global? Not when a parameter, a declaration or the
// method definition it sits in names it. This reads just enough structure to
// tell: function, arrow and catch parameters, `const`/`let`/`var`/`function`/
// `class` declarations (scoped to the enclosing block, or the file at the top
// level), and `name(...) {` on one line, which only a method definition is.
// Where it cannot tell it says the name is global, so the cost of a miss is a
// false finding and never a hidden call.
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'with', 'catch', 'function', 'do', 'else', 'try', 'finally', 'return', 'typeof', 'new', 'await', 'yield']);
const BEFORE_A_METHOD = new Set(['{', '}', ',', ';', '*']);
function localBindingIndex(T, lineOf, targetName) {
  const n = T.length;
  const match = new Int32Array(n).fill(-1);
  const open = { '(': [], '{': [], '[': [] };
  const opener = { ')': '(', '}': '{', ']': '[' };
  for (let k = 0; k < n; k++) {
    const t = T[k];
    if (t.t !== 'punct') continue;
    if (open[t.v]) open[t.v].push(k);
    else if (opener[t.v]) { const o = open[opener[t.v]].pop(); if (o !== undefined) { match[o] = k; match[k] = o; } }
  }
  const cover = new Int32Array(n + 2);
  const shadow = (a, b) => { if (a <= b) { cover[a]++; cover[b + 1]--; } };
  // Hostile nesting must not make this quadratic or overflow the stack, so the
  // work is capped; past the cap every fetch call counts as the global.
  let budget = 40 * n + 1000;
  let gaveUp = false;
  const end = (k) => (k >= 0 ? k : n - 1);

  // The index after an expression that starts at k: stops at a depth-0 , ; ) ] }
  // (and, for an initializer, at a line break).
  const skipExpr = (k, byLine) => {
    const line = k < n ? lineOf(T[k].pos) : 0;
    for (; k < n; k++) {
      if (--budget < 0) { gaveUp = true; return n; }
      const t = T[k];
      if (t.t === 'punct') {
        if (t.v === '(' || t.v === '{' || t.v === '[') { if (match[k] < 0) return n; k = match[k]; continue; }
        if (t.v === ',' || t.v === ';' || t.v === ')' || t.v === ']' || t.v === '}') return k;
      }
      if (byLine && lineOf(t.pos) > line) return k;
    }
    return n;
  };
  // Binding names in the pattern at T[j]; returns the index after it, or n if it is not a pattern.
  const pattern = (j, out, depth = 0) => {
    const t = T[j];
    if (t === undefined || --budget < 0 || depth > 32) { if (budget < 0) gaveUp = true; return n; }
    if (t.t === 'ident') { out.push(j); return j + 1; }
    const close = t.t === 'punct' && (t.v === '{' || t.v === '[') ? match[j] : -1;
    if (close < 0) return n;
    let k = j + 1;
    while (k < close) {
      if (isP(T[k], '...')) { k = pattern(k + 1, out, depth + 1); if (k >= n) return n; }
      else if (t.v === '[') { if (!isP(T[k], ',')) { k = pattern(k, out, depth + 1); if (k >= n) return n; } }
      else if (isP(T[k], '[')) { k = match[k] + 1; if (k <= 0 || !isP(T[k], ':')) return n; k = pattern(k + 1, out, depth + 1); if (k >= n) return n; }
      else if (T[k].t === 'ident' || T[k].t === 'string' || T[k].t === 'num') {
        if (isP(T[k + 1], ':')) { k = pattern(k + 2, out, depth + 1); if (k >= n) return n; }
        else if (T[k].t === 'ident') { out.push(k); k++; }
        else return n;
      } else return n;
      if (isP(T[k], '=')) k = skipExpr(k + 1, false);
      if (isP(T[k], ',')) k++;
      else if (k < close && t.v === '{') return n;
    }
    return close + 1;
  };
  // The binding identifiers in a parameter list whose `(` is at p.
  const params = (p) => {
    const out = [];
    const q = match[p];
    for (let k = p + 1; k < q;) {
      if (isP(T[k], '...')) k++;
      k = pattern(k, out);
      if (k >= n) break;
      if (isP(T[k], '=')) k = skipExpr(k + 1, false);
      if (isP(T[k], ',')) k++;
      else break;
    }
    return out;
  };
  const binds = (idx) => idx.some((k) => T[k].v === targetName);
  // The end of an arrow's body, which starts at k.
  const arrowEnd = (k) => (isP(T[k], '{') ? end(match[k]) : skipExpr(k, true) - 1);

  const braces = [];
  const parens = [];
  for (let k = 0; k < n; k++) {
    const t = T[k];
    const prev = T[k - 1];
    if (t.t === 'punct') {
      if (t.v === '{') braces.push(k);
      else if (t.v === '}') braces.pop();
      else if (t.v === '(') {
        parens.push(k);
        const q = match[k];
        if (q < 0) continue;
        const after = T[q + 1];
        let b = k - 1;
        if (isP(T[b], '*')) b--;
        else if (T[b] && T[b].t === 'ident' && T[b].v !== 'function' && !NOT_A_METHOD.has(T[b].v)) { b--; if (isP(T[b], '*')) b--; }
        const isFunction = isId(T[b], 'function') && !isDot(T[b - 1]) && !isP(T[b - 1], '#');
        const name = T[k - 1];
        const isMethod = !isFunction && after && isP(after, '{') && lineOf(T[q].pos) === lineOf(after.pos)
          && name && name.t === 'ident' && !NOT_A_METHOD.has(name.v) && (k === 1 || BEFORE_A_METHOD.has(T[k - 2]?.v) || (T[k - 2]?.t === 'ident' && ['async', 'static', 'get', 'set'].includes(T[k - 2].v)));
        if ((isFunction || isMethod || (isId(prev, 'catch') && isP(T[k - 2], '}') && !isDot(T[k - 2]))) && isP(after, '{')) { if (binds(params(k))) shadow(k, end(match[q + 1])); }
        else if (isP(after, '=>')) { if (binds(params(k))) shadow(k, arrowEnd(q + 2)); }
      } else if (t.v === ')') parens.pop();
      continue;
    }
    if (t.t !== 'ident') continue;
    if (isDot(prev) || isP(prev, '#')) continue;
    if (t.v === targetName && isP(T[k + 1], '=>')) { shadow(k, arrowEnd(k + 2)); continue; }
    if (t.v === 'const' || t.v === 'let' || t.v === 'var') {
      const names = [];
      for (let j = k + 1; j < n;) {
        j = pattern(j, names);
        if (j >= n) break;
        if (isP(T[j], '=')) j = skipExpr(j + 1, true);
        if (isP(T[j], ',')) j++;
        else break;
      }
      if (binds(names)) {
        const inHeader = parens.length > 0 && (braces.length === 0 || parens[parens.length - 1] > braces[braces.length - 1]);
        if (inHeader) { const q = match[parens[parens.length - 1]]; shadow(parens[parens.length - 1], q >= 0 && isP(T[q + 1], '{') ? end(match[q + 1]) : (q >= 0 ? q : n - 1)); }
        else if (braces.length) shadow(braces[braces.length - 1], end(match[braces[braces.length - 1]]));
        else shadow(0, n - 1);
      }
    } else if (t.v === 'function' || t.v === 'class') {
      let j = k + 1;
      if (isP(T[j], '*')) j++;
      // A function or class declaration binds its name in the enclosing scope; an expression only inside itself.
      let b = k - 1;
      if (isId(T[b], 'async')) b--;
      const declaration = b < 0 || isP(T[b], ';') || isP(T[b], '{') || isP(T[b], '}') || isId(T[b], 'export') || isId(T[b], 'default');
      if (declaration && isId(T[j], targetName)) {
        if (braces.length) shadow(braces[braces.length - 1], end(match[braces[braces.length - 1]]));
        else shadow(0, n - 1);
      }
    }
  }
  if (gaveUp) cover.fill(0);
  else for (let k = 1; k < cover.length; k++) cover[k] += cover[k - 1];

  // A method definition's own name is not a call.
  const isMethodName = (i) => {
    const open = i + 1;
    const q = match[open];
    if (!isP(T[open], '(') || q < 0 || !isP(T[q + 1], '{') || lineOf(T[q].pos) !== lineOf(T[q + 1].pos)) return false;
    const before = T[i - 1];
    return before === undefined || BEFORE_A_METHOD.has(before.v) || (before.t === 'ident' && ['async', 'static', 'get', 'set'].includes(before.v));
  };
  return (i) => cover[i] === 0 && !isMethodName(i);
}

const localFetchIndex = (T, lineOf) => localBindingIndex(T, lineOf, 'fetch');

const PROCESS_SENSITIVE = new Set(['binding', 'dlopen', 'mainModule', 'getBuiltinModule']);
const GLOBAL_CONTAINERS = new Set(['globalThis', 'global', 'window', 'self']);
const GLOBAL_MEMBER_FLAGS = new Map([
  ['fetch', 'fetch'],
  ['XMLHttpRequest', 'xhr'],
  ['WebSocket', 'xhr'],
  ['eval', 'eval'],
  ['Function', 'eval'],
  ['getBuiltinModule', 'getBuiltinModule'],
]);

/** Collect destructured top-level property keys from `{ a, b: alias, 'c': d, ['e']: f } = container`. */
function scanDestructuredGlobalKeys(T, eqIdx) {
  if (!isP(T[eqIdx], '=') || !isP(T[eqIdx - 1], '}')) return null;
  const keys = [];
  let hasComputed = false;
  let depth = 1;
  for (let j = eqIdx - 2; j >= 0 && depth > 0; j--) {
    if (isP(T[j], '}')) depth++;
    else if (isP(T[j], '{')) { depth--; if (depth === 0) break; }
    else if (depth === 1) {
      const beforeKey = T[j - 1];
      const afterKey = T[j + 1];
      if (T[j].t === 'ident' && (isP(beforeKey, '{') || isP(beforeKey, ',')) && (isP(afterKey, ':') || isP(afterKey, ',') || isP(afterKey, '}') || isP(afterKey, '='))) {
        keys.push(T[j].v);
      } else if (isStr(T[j]) && ((isP(beforeKey, '{') || isP(beforeKey, ',')) && isP(afterKey, ':') || (isP(beforeKey, '[') && isP(afterKey, ']') && isP(T[j + 2], ':')))) {
        keys.push(T[j].v);
      } else if (isP(T[j], ']') && isP(afterKey, ':')) {
        if (!(isStr(beforeKey) && isP(T[j - 2], '['))) hasComputed = true;
      }
    }
  }
  return depth === 0 ? { keys, hasComputed } : null;
}

// Apart from a readable import, an ES module can only load a file through the
// Function constructor or `process`. A loaded file that names a way to either, in
// code or in a string, makes the load graph unknown, whatever it does with it.
const LOADER_NAME = /constructor|getBuiltinModule|mainModule|getOwnProperty(?:Descriptors?|Names)|ownKeys|execve|dlopen/;

// Members of `process` that cannot load or run a file, nor hand back `process`
// itself as on() does. Any other use of it makes the load graph unknown.
const SAFE_PROCESS_MEMBERS = new Set([
  'arch', 'argv', 'cwd', 'emitWarning', 'env', 'exit', 'exitCode', 'hrtime', 'memoryUsage', 'nextTick',
  'pid', 'platform', 'stderr', 'stdin', 'stdout', 'uptime', 'version', 'versions',
]);

/**
 * Everything a source file loads, read from tokens: the module specifiers it
 * names (already decoded to the value Node loads), the loads whose target the
 * audit cannot read, and the findings raised by what the tokens say.
 */
function scanLoads(T, lineOf) {
  const specs = [];
  const computed = [];
  const dynamic = [];
  // Loads named by neither a specifier nor a warning, so only the graph needs to know.
  let opaque = false;
  // The end of all string text so far, so a name split over several strings is still seen.
  let text = '';
  // Finding name -> source position of the first token that raised it.
  const flags = new Map();
  const hooks = new Map();
  let at = 0;
  const flag = (name) => { if (!flags.has(name)) flags.set(name, at); };
  const hook = (name) => { if (!hooks.has(name)) hooks.set(name, at); };
  // Is T[i] called, `x(` or `x?.(`? Returns the index of the `(`, or -1.
  const callAt = (i) => (isP(T[i + 1], '(') ? i + 1 : isP(T[i + 1], '?.') && isP(T[i + 2], '(') ? i + 2 : -1);
  let fetchIsGlobal = null;
  let selfIsGlobal = null;
  const indexes = (x) => x !== undefined && (x.t === 'ident' || x.t === 'string' || x.t === 'tpl' || x.t === 'num' || isP(x, ')') || isP(x, ']'));
  const literalArg = (open) => isStr(T[open + 1]) && (isP(T[open + 2], ',') || isP(T[open + 2], ')'));
  const recordProcessMember = (m, pos) => {
    if (!m) return;
    if (m.name === 'binding' || m.name === 'dlopen') flag('binding');
    else if (m.name === 'mainModule') hook('process.mainModule');
    else if (m.name === 'getBuiltinModule') flag('getBuiltinModule');
    else if (m.name === null) dynamic.push({ pos, what: 'process[...]' });
  };
  // Reading a safe member of `process` keeps the graph known; any other use, or none, does not.
  const recordProcessUse = (m, pos) => {
    if (!m || !SAFE_PROCESS_MEMBERS.has(m.name)) opaque = true;
    recordProcessMember(m, pos);
  };
  const recordGlobalMember = (name, pos, spanEnd, containerName) => {
    if (GLOBAL_MEMBER_FLAGS.has(name)) flag(GLOBAL_MEMBER_FLAGS.get(name));
    else if (name === 'require') {
      computed.push({ pos, what: 'through an alias of require' });
      if (spanEnd !== undefined && T[spanEnd]?.t !== 'ident') {
        const open = callAt(spanEnd);
        if (open >= 0 && literalArg(open)) specs.push(T[open + 1]);
      }
    } else if (name === 'process') {
      if (spanEnd !== undefined) recordProcessUse(memberSpanAfter(T, spanEnd), pos);
      else dynamic.push({ pos, what: `${containerName}.process destructure` });
    } else if (name === null) {
      dynamic.push({ pos, what: `${containerName}[...]` });
    }
  };
  for (let i = 0; i < T.length; i++) {
    const t = T[i];
    at = t.pos;
    const prev = T[i - 1];
    const next = T[i + 1];
    if (t.t === 'string' || t.t === 'tpl') {
      text += t.v;
      if (LOADER_NAME.test(text)) opaque = true;
      text = text.slice(-40); // longer than any name in LOADER_NAME
    }
    // Two exceptions: a class's own constructor(), and reading x.constructor.name.
    if ((t.t === 'ident' || t.t === 'regex') && LOADER_NAME.test(t.v)
      && !(isId(t, 'constructor') && ((isP(next, '(') && !isDot(prev)) || (isDot(prev) && isDot(next) && isId(T[i + 2], 'name'))))) opaque = true;
    if (t.t === 'string') {
      if (t.v === 'getBuiltinModule') flag('getBuiltinModule');
      if (t.v === '_load' && isP(prev, '[')) hook('Module._load');
      if (t.v === 'mainModule' && isP(prev, '[') && indexes(T[i - 2])) hook('process.mainModule');
      // x['constructor'], where the bracket indexes a value and does not open an array or a computed key.
      if (t.v === 'constructor' && isP(prev, '[') && indexes(T[i - 2]) && !isId(T[i - 2], 'module')) dynamic.push({ pos: t.pos, what: "['constructor']" });
      if ((t.v === 'eval' || t.v === 'Function') && isP(prev, '[') && indexes(T[i - 2])) dynamic.push({ pos: t.pos, what: `['${t.v}']` });
      continue;
    }
    if (t.t !== 'ident') continue;
    switch (t.v) {
      case 'import':
        if (isP(next, '(')) { if (literalArg(i + 1)) specs.push(T[i + 2]); else computed.push({ pos: t.pos, what: 'specifier' }); }
        else if (isDot(prev) || isP(next, '.')) { // x.import, import.meta
          if (!isDot(prev) && !isId(T[i + 2], 'meta')) opaque = true; // import.defer(), import.source()
          break;
        }
        else if (isStr(next)) specs.push(next);
        else { const s = importClauseSpec(T, i); if (s) specs.push(s); else if (!isP(next, ':')) opaque = true; }
        break;
      case 'export': {
        const s = isDot(prev) ? undefined : exportFromSpec(T, i);
        if (s) specs.push(s);
        break;
      }
      case 'require': {
        const member = memberAfter(T, i);
        if (member && member.name === 'extensions') hook('require.extensions');
        if (isId(prev, 'typeof')) break;
        const open = callAt(i);
        if (open >= 0) { if (literalArg(open)) specs.push(T[open + 1]); else computed.push({ pos: t.pos, what: 'specifier' }); }
        else if (member) { if (member.name === null || member.name === 'call' || member.name === 'apply' || member.name === 'bind') computed.push({ pos: t.pos, what: 'through an alias of require' }); }
        else if (isDot(prev)) { if (isId(T[i - 2], 'module') || isId(T[i - 2], 'mainModule') || GLOBAL_CONTAINERS.has(T[i - 2]?.v)) computed.push({ pos: t.pos, what: 'through an alias of require' }); }
        else if (isP(next, ':') && (isP(prev, '{') || isP(prev, ','))) break; // an object key
        else computed.push({ pos: t.pos, what: 'through an alias of require' });
        break;
      }
      case 'createRequire': computed.push({ pos: t.pos, what: 'through createRequire()' }); break;
      case 'arguments': if (isP(next, '[')) computed.push({ pos: t.pos, what: 'through arguments[]' }); break;
      case 'module': { const m = memberAfter(T, i); if (m && m.name === 'constructor') hook('module.constructor'); break; }
      case '_load': if (isDot(prev)) hook('Module._load'); break;
      case 'process': {
        if (isDot(prev) && !GLOBAL_CONTAINERS.has(T[i - 2]?.v)) {
          // A non-global receiver is not the process object, unless the member is one only it has.
          const member = memberAfter(T, i);
          if (!member || !PROCESS_SENSITIVE.has(member.name)) break;
        }
        if (isP(prev, '#') || (isP(next, ':') && (isP(prev, '{') || isP(prev, ',')))) break;
        if (!isId(prev, 'typeof') || memberSpanAfterExpr(T, i)) recordProcessUse(memberSpanAfterExpr(T, i), t.pos);
        break;
      }
      case 'globalThis':
      case 'global':
      case 'window':
      case 'self': {
        if (isDot(prev) || isP(prev, '#') || (isP(next, ':') && (isP(prev, '{') || isP(prev, ',')))) break;
        if (t.v === 'self') {
          selfIsGlobal ??= localBindingIndex(T, lineOf, 'self');
          if (!selfIsGlobal(i)) break;
        }
        let span = memberSpanAfterExpr(T, i);
        while (span && GLOBAL_CONTAINERS.has(span.name)) span = memberSpanAfter(T, span.end);
        if (span) {
          recordGlobalMember(span.name, t.pos, span.end, t.v);
        } else if (!isId(prev, 'typeof') && !isId(prev, 'instanceof')) {
          const destr = scanDestructuredGlobalKeys(T, i - 1);
          if (destr) {
            if (destr.hasComputed) dynamic.push({ pos: t.pos, what: `computed destructuring of ${t.v}` });
            for (const k of destr.keys) recordGlobalMember(k, t.pos, undefined, t.v);
          } else {
            dynamic.push({ pos: t.pos, what: `${t.v} reference` });
          }
        }
        break;
      }
      case 'getBuiltinModule': flag('getBuiltinModule'); break;
      case 'fetch':
        if (callAt(i) >= 0 && !isDot(prev) && !isP(prev, '#')) {
          fetchIsGlobal ??= localFetchIndex(T, lineOf);
          if (fetchIsGlobal(i)) flag('fetch');
        }
        break;
      case 'XMLHttpRequest': case 'WebSocket': flag('xhr'); break;
      case 'Function': {
        if (callAt(i) >= 0) { flag('eval'); break; }
        if (isDot(prev) || isP(prev, '#') || isId(prev, 'instanceof') || isId(prev, 'typeof') || (isP(next, ':') && (isP(prev, '{') || isP(prev, ',')))) break;
        const m = memberAfter(T, i);
        if (m && m.name === 'prototype') break;
        dynamic.push({ pos: t.pos, what: m && (m.name === 'call' || m.name === 'apply' || m.name === 'bind') ? `Function.${m.name}` : 'Function used as a value' });
        break;
      }
      case 'Reflect': {
        const m = isDot(prev) ? undefined : memberAfter(T, i);
        if (m && (m.name === 'construct' || m.name === 'apply')) dynamic.push({ pos: t.pos, what: `Reflect.${m.name}` });
        break;
      }
      case 'constructor':
        // module.constructor is a finding of its own; x.constructor.name cannot run code.
        if (isDot(prev) && !isId(T[i - 2], 'module') && !(isDot(next) && T[i + 2]?.t === 'ident' && T[i + 2].v === 'name')) dynamic.push({ pos: t.pos, what: '.constructor' });
        break;
      // eval used as a value ((0, eval)(x), const e = eval) is an indirect call.
      case 'eval': if (callAt(i) >= 0 || !(isDot(prev) || (isP(next, ':') && (isP(prev, '{') || isP(prev, ','))))) flag('eval'); break;
      default: break;
    }
  }
  return { specs, computed, dynamic, flags, hooks, opaque };
}

// Where a relative specifier lands, resolved the way an ES module resolves it
// (a URL, so ./%2e%2e/ is ../ and ./%6eode_modules/ is ./node_modules/): null
// inside the plugin, 'outside' when it leaves the plugin directory, 'unpinned'
// when it goes through a directory the integrity lock never hashes.
const SKIPPED_BY_LOCK = new Set(['node_modules', '.git']);
function relativeReach(fromRel, spec) {
  const dir = path.posix.dirname(fromRel);
  const base = 'file:///plugin/' + (dir === '.' ? '' : dir.split('/').map(encodeURIComponent).join('/') + '/');
  let url;
  try { url = new URL(spec, base); } catch { return 'outside'; }
  if (url.protocol !== 'file:' || !url.pathname.startsWith('/plugin/')) return 'outside';
  const decode = (seg) => { try { return decodeURIComponent(seg).toLowerCase(); } catch { return seg.toLowerCase(); } };
  return url.pathname.slice('/plugin/'.length).split('/').some((seg) => SKIPPED_BY_LOCK.has(decode(seg))) ? 'unpinned' : null;
}

// Strings under main, exports and imports are paths Node loads. Bare names in
// imports are packages, and a bare package is already a finding as an import.
function packageJsonTargets(pkg) {
  const out = [];
  const walk = (value, key, isPath) => {
    if (typeof value === 'string') { if (isPath || /^\.{0,2}[/\\]/.test(value) || /^[a-zA-Z]:/.test(value)) out.push({ key, value }); }
    else if (Array.isArray(value)) value.forEach((v) => walk(v, key, isPath));
    else if (value && typeof value === 'object') Object.values(value).forEach((v) => walk(v, key, isPath));
  };
  if (pkg && typeof pkg === 'object') {
    walk(pkg.main, 'main', true);
    walk(pkg.exports, 'exports', false);
    walk(pkg.imports, 'imports', false);
  }
  return out;
}

// Compiled code the audit cannot read. require() tries .js, .json and .node in
// turn, so a name with no extension (or a directory's index) can land on one.
const NATIVE_EXTS = ['.node', '.wasm'];
const resolvesToNative = (abs) => NATIVE_EXTS.some((ext) => existsSync(abs + ext) || existsSync(path.join(abs, 'index' + ext)));
const NATIVE_TARGET_ISSUE = 'resolves to a native addon or WebAssembly file, compiled code the audit cannot read';

function listCode(dir) {
  const rel = (abs) => path.relative(dir, abs).split(path.sep).join('/');
  // Not walked, but reported: the engine imports whatever the entry reaches,
  // and registry plugins must be dependency-free, so a committed node_modules
  // is code the audit would otherwise never read.
  const nodeModules = [];
  const all = listTree(dir, {
    skip: (e, parent) => {
      if (e.name === 'node_modules') { nodeModules.push(rel(path.join(parent, e.name))); return true; }
      return e.name === '.git';
    },
    // Deliberately walks INTO a nested checkout. This is a deny-list scan over
    // third-party plugin code: a directory that could opt out of the audit by
    // planting a `.git` marker is a place to hide a forbidden import.
    allowNestedCheckouts: true,
    // ...and follows links, for the same reason. `import()` resolves a symlink
    // of either kind, so whatever a link reaches is code the plugin can load:
    // a symlinked file (which the hand-rolled walk this replaced did read) and
    // a symlinked directory (which it did not — a hole this closes). walkTree
    // stops at a link onto its own ancestor, so a loop cannot hang the audit.
    links: 'follow',
  });
  const files = all.filter(isCodeFile).map((abs) => ({ abs, rel: rel(abs) }));
  // A native addon is not code the audit reads, so it is reported by name.
  const natives = all.filter((abs) => path.extname(abs).toLowerCase() === '.node').map(rel);
  // Node reads package.json by exact name, which a case-insensitive filesystem
  // matches in any case.
  const packages = all.filter((abs) => path.basename(abs).toLowerCase() === 'package.json').map((abs) => ({ abs, rel: rel(abs) }));
  return { files, packages, nodeModules, natives, tree: all.map(rel) };
}

// The entry the engine imports, chosen as validateManifest() in plugins/_engine.mjs does.
function manifestEntry(dir) {
  try {
    const { entry } = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const abs = path.resolve(dir, typeof entry === 'string' && entry.trim() ? entry : 'index.mjs');
    return path.relative(dir, abs).split(path.sep).join('/');
  } catch { return null; }
}

/**
 * The files manifest.entry loads, following the imports the audit read. Null
 * means it cannot tell, and then every file counts as loaded: there is no
 * readable manifest or entry, or a loaded file is not a plain .mjs module, has a
 * load the audit cannot read, or imports something that is not a file in the tree.
 *
 * CommonJS is not followed: `module`, `arguments` and `require` itself give it too
 * many ways to load a file. Like the rest of the audit this reads names, so a name
 * computed at run time or read from data gets past it, as it does in a single file.
 * @param {string} dir
 * @param {string[]} tree every file in the plugin
 * @param {Map<string, { specs: Set<string>, opaque: boolean }>} loadsOf by code file
 * @returns {Set<string> | null}
 */
function loadedFiles(dir, tree, loadsOf) {
  const entry = manifestEntry(dir);
  if (entry === null || !loadsOf.has(entry)) return null;
  // macOS and Windows open lib.mjs for ./LIB.mjs, so names match in any case.
  const fold = (rel) => rel.normalize('NFC').toLowerCase();
  /** @type {Map<string, string[]>} */
  const byName = new Map();
  for (const rel of tree) {
    const name = fold(rel);
    const same = byName.get(name);
    if (same) same.push(rel); else byName.set(name, [rel]);
  }
  const root = realpathSync(dir);
  const loaded = new Set([entry]);
  for (const rel of loaded) { // a Set also visits what is added while it is walked
    // Node loads what a symlink points to, whatever the link is called.
    if (realpathSync(path.join(dir, rel)) !== path.join(root, rel)) return null;
    if (path.extname(rel) === '.json') continue;
    const loads = loadsOf.get(rel);
    if (!loads || loads.opaque || path.extname(rel) !== '.mjs') return null;
    const from = rel.split('/').map(encodeURIComponent).join('/');
    // An import that climbs out of the plugin and back in by its folder's name lands
    // where that name says, and the name is not known here. Two roots tell it apart.
    const within = (root, spec) => {
      const { pathname } = new URL(spec, `file:///${root}/${from}`);
      return pathname.startsWith(`/${root}/`) ? decodeURIComponent(pathname.slice(root.length + 2)) : null;
    };
    for (const spec of loads.specs) {
      if (ALLOWED_NODE.has(spec) || ALLOWED_NODE.has('node:' + spec)) continue;
      // A package.json "imports" name can map to any file, and a builtin off the allowlist can run one.
      if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
      let hit;
      try {
        const target = within('a', spec);
        if (target !== null && target === within('b', spec)) hit = byName.get(fold(target));
      } catch { /* not a URL Node can import */ }
      if (!hit) return null;
      for (const file of hit) loaded.add(file);
    }
  }
  return loaded;
}

const UNREADABLE_ISSUE = {
  unterminated: 'file could not be fully read — it ends inside a template literal or a comment, which hides everything after it from this audit',
  capped: `file could not be fully read — more than ${MAX_RUNS} readings of "/" (regex or division) or of an HTML-like comment, so the audit cannot tell what it loads`,
};

/**
 * The findings one reading of a file raises, and the warnings it adds.
 * @param {string} rel
 * @param {any[]} tokens
 * @param {(pos: number) => number} lineOf
 * @param {Array<{file:string, line:number, issue:string}>} warnings
 * @param {Set<string>} warned
 * @param {(spec: string) => boolean} nativeFor whether a relative specifier resolves to a native or WebAssembly file
 * @param {{ specs: Set<string>, opaque: boolean }} loads what the file loads, for loadedFiles()
 */
function auditTokens(rel, tokens, lineOf, warnings, warned, nativeFor, loads) {
  /** @type {Array<{file:string, issue:string, line:number}>} */
  const findings = [];
  const { specs, computed, dynamic, flags, hooks, opaque } = scanLoads(tokens, lineOf);
  // Code built by eval or the Function constructor can import any file, and the
  // loader's own hooks and native bindings can load one.
  if (opaque || computed.length || dynamic.length || hooks.size || ['eval', 'getBuiltinModule', 'binding'].some((name) => flags.has(name))) loads.opaque = true;
  for (const { v: spec, pos } of specs) {
    loads.specs.add(spec);
    const line = lineOf(pos);
    const isRelative = spec.startsWith('./') || spec.startsWith('../');
    const cleanSpec = spec.split(/[?#]/)[0];
    // require() reads "?" and "#" as file name characters and import reads them as
    // URL syntax, so judge both spellings: the raw one and the one with the
    // query or fragment stripped.
    const exts = [...new Set([path.extname(spec), path.extname(cleanSpec)])].filter(Boolean);
    // Judged on the raw name, never lower-cased: whether an import is safe is
    // what Node does with that exact spelling.
    if (isRelative && exts.some((ext) => ext !== ext.toLowerCase())) findings.push({ file: rel, issue: `relative import "${spec}" uses a non-canonical extension`, line });
    else if (isRelative && exts.some((ext) => ext !== '.json' && !CODE_EXTS.has(ext))) findings.push({ file: rel, issue: `relative import "${spec}" loads a file type the audit does not read`, line });
    if (isRelative && nativeFor(spec)) findings.push({ file: rel, issue: `relative import "${spec}" ${NATIVE_TARGET_ISSUE}`, line });
    const reach = isRelative ? relativeReach(rel, spec) : null;
    if (reach === 'outside') findings.push({ file: rel, issue: `relative import "${spec}" leaves the plugin directory — it reaches code the integrity lock does not pin`, line });
    else if (reach === 'unpinned') findings.push({ file: rel, issue: `relative import "${spec}" goes through node_modules or .git — the integrity lock does not hash them, so a file that appears there after install would run unnoticed`, line });
    const isNode = spec.startsWith('node:') || ['crypto', 'url', 'path', 'buffer', 'util', 'fs', 'os', 'zlib', 'stream', 'events', 'assert', 'querystring'].includes(spec);
    if (FORBIDDEN_MODULES.has(spec)) findings.push({ file: rel, issue: `forbidden import "${spec}" — community plugins egress only through ctx.fetch and may not spawn/raw-socket`, line });
    else if (isNode && !ALLOWED_NODE.has(spec) && !ALLOWED_NODE.has('node:' + spec)) findings.push({ file: rel, issue: `node builtin "${spec}" is not on the plugin allowlist`, line });
    else if (!isRelative && !isNode) findings.push({ file: rel, issue: `bare-specifier import "${spec}" — registry plugins must be dependency-free (relative + allowlisted node: builtins only)`, line });
  }
  // Direct egress / code-exec primitives (ctx.fetch / x.fetch are fine).
  for (const flag of ['fetch', 'xhr', 'eval']) if (flags.has(flag)) findings.push({ file: rel, issue: SCAN_ISSUES[flag], line: lineOf(flags.get(flag)) });
  for (const [list, describe] of [[computed, computedIssue], [dynamic, dynamicIssue]]) {
    for (const { pos, what } of list) {
      const line = lineOf(pos);
      const issue = describe(what);
      if (!warned.has(`${line}:${issue}`)) { warned.add(`${line}:${issue}`); warnings.push({ file: rel, line, issue }); }
    }
  }
  for (const [what, pos] of hooks) findings.push({ file: rel, issue: loaderHookIssue(what), line: lineOf(pos) });
  for (const flag of ['getBuiltinModule', 'binding']) if (flags.has(flag)) findings.push({ file: rel, issue: SCAN_ISSUES[flag], line: lineOf(flags.get(flag)) });
  return findings;
}

/**
 * `warnings` never fail the audit. They name patterns approved plugins still
 * use that the audit cannot see through, and what would be a finding in a file
 * manifest.entry never loads, so a reviewer and the installing user are told
 * rather than shown a clean result.
 *
 * @param {string} dir absolute plugin directory
 * @returns {{ ok: boolean, findings: Array<{file:string, issue:string}>, warnings: Array<{file:string, line:number, issue:string}> }}
 */
export function auditPlugin(dir) {
  const findings = [];
  const warnings = [];
  const { files, packages, nodeModules, natives, tree } = listCode(dir);
  /** Findings that only count in a file the entry loads. @type {Array<{file:string, issue:string, line:number}>} */
  const inFiles = [];
  /** @type {Map<string, { specs: Set<string>, opaque: boolean }>} */
  const loadsOf = new Map();
  for (const rel of natives) findings.push({ file: rel, issue: 'native addon (.node) — compiled code the audit cannot read, and no registry plugin needs one' });
  for (const rel of nodeModules) findings.push({ file: rel, issue: 'node_modules directory — registry plugins must be dependency-free, and the audit and integrity lock do not read it' });
  for (const { abs, rel } of packages) {
    let pkg;
    // Node drops a leading byte order mark before it parses a package.json.
    try { pkg = JSON.parse(readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')); } catch {
      findings.push({ file: rel, issue: 'package.json could not be parsed — Node rejects it, and the audit reads main, exports and imports from it' });
      continue;
    }
    for (const { key, value } of packageJsonTargets(pkg)) {
      const reach = relativeReach(rel, value);
      if (reach === 'outside') findings.push({ file: rel, issue: `package.json "${key}" points at "${value}", which leaves the plugin directory — it reaches code the integrity lock does not pin` });
      else if (reach === 'unpinned') findings.push({ file: rel, issue: `package.json "${key}" points at "${value}", which goes through node_modules or .git — the integrity lock does not hash them, so a file that appears there after install would run unnoticed` });
      const cleanValue = value.split(/[?#]/)[0];
      const exts = [...new Set([path.extname(value), path.extname(cleanValue)])].filter(Boolean);
      if (exts.some((ext) => ext !== '.json' && !CODE_EXTS.has(ext))) findings.push({ file: rel, issue: `package.json "${key}" points at "${value}", a file type the audit does not read` });
      else if (!reach) {
        const native = [value, cleanValue].some((candidate) => {
          let decoded = candidate;
          try { decoded = decodeURIComponent(candidate); } catch { /* keep the raw spelling */ }
          return resolvesToNative(path.resolve(path.dirname(abs), decoded));
        });
        if (native) findings.push({ file: rel, issue: `package.json "${key}" points at "${value}", which ${NATIVE_TARGET_ISSUE}` });
      }
    }
  }
  for (const { abs, rel } of files) {
    const src = readFileSync(abs, 'utf8');
    // An ES module has no HTML-like comments; any other file might be CommonJS.
    const ext = path.extname(abs).toLowerCase();
    const { runs, capped, lineOf } = lexJs(src, { html: ext !== '.mjs' && ext !== '.mts' });
    // A run that ends inside a template or a comment is not what Node runs: Node
    // rejects the file. Drop such runs unless every run is one.
    const complete = runs.filter((r) => !r.incomplete);
    if (complete.length === 0) findings.push({ file: rel, issue: UNREADABLE_ISSUE.unterminated });
    if (capped) findings.push({ file: rel, issue: UNREADABLE_ISSUE.capped });
    const seen = new Set();
    const warned = new Set();
    const loads = { specs: new Set(), opaque: false };
    loadsOf.set(rel, loads);
    // Node decodes percent-escapes in a module specifier, and a path that leaves the plugin is a finding of its own.
    const nativeFor = (spec) => {
      return [spec, spec.split(/[?#]/)[0]].some((candidate) => {
        let decoded = candidate;
        try { decoded = decodeURIComponent(candidate); } catch { /* keep the raw spelling */ }
        const target = path.resolve(dir, path.dirname(rel), decoded);
        return target.startsWith(dir + path.sep) && resolvesToNative(target);
      });
    };
    (complete.length ? complete : runs).forEach((run, index) => {
      // Every run is a reading of the same file, so report what any of them
      // loads, once: the first run as it is, later runs only for what is new.
      for (const f of auditTokens(rel, run.tokens, lineOf, warnings, warned, nativeFor, loads)) {
        if (index === 0 || !seen.has(f.issue)) inFiles.push(f);
        seen.add(f.issue);
      }
    });
    // About what the plugin ships, not what runs, so it fails in every file.
    if (firewallRe.test(src)) findings.push({ file: rel, issue: 'commercial/monetization wording in a shipped community plugin (keep it mission-framed)' });
  }
  const loaded = loadedFiles(dir, tree, loadsOf);
  for (const { file, issue, line } of inFiles) {
    if (!loaded || loaded.has(file)) findings.push({ file, issue });
    else warnings.push({ file, line, issue: notLoadedIssue(issue) });
  }
  return { ok: findings.length === 0, findings, warnings };
}

// CLI: node plugin-audit.mjs <dir>
if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE);
  const dir = args.find(a => !a.startsWith('-'));
  if (!dir) { console.error(USAGE); process.exit(2); }
  let result;
  try { result = auditPlugin(path.resolve(dir)); } catch (e) { console.error('audit failed:', e.message); process.exit(2); }
  for (const w of result.warnings) console.log(`⚠ ${w.file}:${w.line}: ${w.issue}`);
  if (result.ok) { console.log('✓ audit clean'); process.exit(0); }
  for (const f of result.findings) console.log(`✗ ${f.file}: ${f.issue}`);
  process.exit(1);
}
