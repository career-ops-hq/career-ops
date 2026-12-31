// tests/import-cycles.test.mjs — no static import cycle among the root scripts
// and lib/.
//
// followup-cadence.mjs, funnel-velocity.mjs and stats.mjs used to import each
// other in a ring. Node loads a ring as long as no module in it reads another's
// export at the top level; add one such read and a script can die at load.
//
// Edges come from lib/js-lexer.mjs, so an import quoted in a comment or a string
// is not one. A dynamic import() runs after loading and does not count. Imports
// of files outside the two directories (providers/, plugins/) are not followed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lexJs } from '../lib/js-lexer.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Static relative specifiers: a string right after `from`, or after a bare `import`. */
function staticImports(source) {
  const { runs, capped } = lexJs(source);
  assert.ok(!capped, 'the lexer could not read the whole file');
  const specs = runs.flatMap(({ tokens }) => tokens
    .filter((t, i) => t.t === 'string' && tokens[i - 1]?.t === 'ident' && ['from', 'import'].includes(tokens[i - 1].v))
    .map((t) => t.v));
  return [...new Set(specs)].filter((s) => s.startsWith('.'));
}

/** @param {Map<string, string>} sources - repo-relative path to source text. */
function importGraph(sources) {
  return new Map([...sources].map(([file, source]) => [
    file,
    staticImports(source).map((s) => posix.join(posix.dirname(file), s)).filter((f) => sources.has(f)),
  ]));
}

/** One `a -> b -> a` path per import that closes a ring. */
function findCycles(graph) {
  const cycles = [];
  const done = new Set();
  const path = [];
  const visit = (file) => {
    if (done.has(file)) return;
    const at = path.indexOf(file);
    if (at !== -1) {
      cycles.push([...path.slice(at), file].join(' -> '));
      return;
    }
    path.push(file);
    graph.get(file).forEach(visit);
    path.pop();
    done.add(file);
  };
  [...graph.keys()].forEach(visit);
  return cycles;
}

test('control: a ring is found, through import, re-export and a bare import', () => {
  const graph = importGraph(new Map([
    ['a.mjs', "import { b } from './lib/b.mjs';"],
    ['lib/b.mjs', "export { c } from '../c.mjs';"],
    ['c.mjs', "import './a.mjs';"],
  ]));
  assert.deepEqual(findCycles(graph), ['a.mjs -> lib/b.mjs -> c.mjs -> a.mjs']);
});

test('control: a comment, a string and a dynamic import are not edges', () => {
  const graph = importGraph(new Map([
    ['a.mjs', "import { b } from './b.mjs';"],
    ['b.mjs', "// import { a } from './a.mjs';\nconst s = \"import './a.mjs'\";\nconst a = () => import('./a.mjs');"],
  ]));
  assert.deepEqual(findCycles(graph), []);
});

test('the root scripts and lib/ have no static import cycle', () => {
  const files = ['', 'lib/'].flatMap((dir) => readdirSync(join(ROOT, dir))
    .filter((name) => name.endsWith('.mjs'))
    .map((name) => dir + name));
  const graph = importGraph(new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')])));
  assert.ok(graph.get('followup-cadence.mjs').includes('lib/status-log.mjs'), 'the scan reads real imports');
  assert.deepEqual(findCycles(graph), []);
});
