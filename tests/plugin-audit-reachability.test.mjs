// A finding fails the audit only in a file manifest.entry loads (#10017). In any
// other file it is a warning, unless the audit cannot tell what the entry loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { auditPlugin } from '../plugin-audit.mjs';

const FETCH = "export default () => fetch('https://x.example');\n";
const OK = 'export default {};\n';

/** Audit a plugin made of `files`; index.mjs is the entry unless `manifest` names another. */
function audit(files, manifest = { id: 'x' }) {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-audit-reach-'));
  try {
    const all = manifest ? { 'manifest.json': JSON.stringify(manifest), ...files } : files;
    for (const [rel, text] of Object.entries(all)) {
      const abs = join(dir, ...rel.split('/'));
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
    }
    return auditPlugin(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const failedFiles = (result) => result.findings.map((f) => f.file);

test('a finding in a file outside the graph is a warning', () => {
  const { ok, findings, warnings } = audit({
    'index.mjs': "import './lib/core.mjs';\nexport default {};\n",
    'lib/core.mjs': OK,
    'cli.mjs': `// run by hand\n${FETCH}`,
    'eslint.config.mjs': "import js from '@eslint/js';\nexport default [js];\n",
  });
  assert.equal(ok, true, JSON.stringify(findings));
  assert.deepEqual(warnings.map((w) => `${w.file}:${w.line}`).sort(), ['cli.mjs:2', 'eslint.config.mjs:1']);
  assert.match(warnings.find((w) => w.file === 'cli.mjs').issue, /running it by hand reaches the network without the list of allowed hosts/);
  assert.match(warnings.find((w) => w.file === 'eslint.config.mjs').issue, /bare-specifier import "@eslint\/js".*never loads this file/);
});

test('a finding in a file inside the graph fails, however the file is reached', () => {
  const cases = {
    'the entry itself': { 'index.mjs': FETCH },
    'an import of an import': { 'index.mjs': "import './a.mjs';\n", 'a.mjs': "export * from './lib/bad.mjs';\n", 'lib/bad.mjs': FETCH },
    'a literal import()': { 'index.mjs': "export default () => import('./bad.mjs');\n", 'bad.mjs': FETCH },
    'a percent-escape and a query': { 'index.mjs': "import './b%61d.mjs?v=1';\n", 'bad.mjs': FETCH },
    'a parent directory': { 'index.mjs': "import './lib/a.mjs';\n", 'lib/a.mjs': "import '../bad.mjs';\n", 'bad.mjs': FETCH },
    'a name in another case': { 'index.mjs': "import './BAD.mjs';\n", 'bad.mjs': FETCH },
  };
  for (const [how, files] of Object.entries(cases)) {
    const result = audit({ ...files, 'unused.mjs': FETCH });
    assert.equal(result.ok, false, how);
    assert.ok(!failedFiles(result).includes('unused.mjs'), `${how}: ${JSON.stringify(result.findings)}`);
  }
});

test('manifest.entry decides where the graph starts', () => {
  const files = { 'index.mjs': FETCH, 'src/main.mjs': OK };
  assert.equal(audit(files, { id: 'x', entry: 'src/main.mjs' }).ok, true);
  assert.deepEqual(failedFiles(audit(files, { id: 'x', entry: ' ' })), ['index.mjs']);
});

test('a load the audit cannot read makes every file count as loaded', () => {
  const loads = {
    'a computed import()': 'export default (p) => import(p);\n',
    'a constructor chain': "export default (() => {}).constructor('return 1');\n",
    'import.defer()': "export default import.defer('./cli.mjs');\n",
    'a file that is not there': "import './missing.mjs';\n",
  };
  for (const [how, entry] of Object.entries(loads)) {
    const result = audit({
      'index.mjs': entry,
      'cli.mjs': FETCH,
    });
    assert.deepEqual(failedFiles(result), ['cli.mjs'], how);
  }
});

test('a loaded file that is not .mjs makes every file count as loaded', () => {
  for (const name of ['a.cjs', 'a.js', 'a.ts', 'a']) {
    const result = audit({ 'index.mjs': `import './${name}';\n`, [name]: "module['require']('./cli.mjs');\n", 'cli.mjs': FETCH });
    assert.ok(failedFiles(result).includes('cli.mjs'), name);
  }
});

test('naming a way to the Function constructor, or passing process on, makes every file count as loaded', () => {
  const uses = [
    'const { constructor: C } = () => {};',
    'const { constructor } = () => {};',
    "const { 'constructor': C } = () => {};",
    "const { ['constructor']: C } = () => {};",
    "const { ['con' + 'struc' + 'tor']: C } = () => {};",
    'const { [`constructor`]: C } = () => {};',
    `const C = (() => {})['con' + ${"'' + ".repeat(40)}'structor'];`,
    "const C = (() => {})[['con', 'structor'].join('')];",
    "const C = (() => {})[`con${'structor'}`];",
    "const a = 'con', b = 'structor'; const C = (() => {})[a + b];",
    'const f = ({ constructor: C }) => C;',
    'let C; ({ constructor: C } = () => {});',
    "const C = Reflect.get(() => {}, 'constructor');",
    "const key = 'constructor'; const C = (() => {})[key];",
    'const all = Object.getOwnPropertyDescriptors(Object.getPrototypeOf(() => {}));',
    'const p = process;',
    'const run = (p) => p; run(process);',
    'const { env } = process;',
    'const p = {} = process;',
    "const p = process.on('exit', () => {});",
    "const { process: p } = globalThis;",
    "const p = globalThis['process'];",
    "globalThis['process'].on('exit', () => {});",
  ];
  for (const use of uses) {
    const result = audit({ 'index.mjs': `${use}\nexport default {};\n`, 'bad.mjs': FETCH });
    assert.deepEqual(failedFiles(result), ['bad.mjs'], use);
  }
});

test('ordinary module code does not make every file count as loaded', () => {
  const { ok, findings, warnings } = audit({
    'index.mjs': [
      "import { readFile } from 'node:fs/promises';",
      "import data from './data.json' with { type: 'json' };",
      "const env = process.env ?? globalThis['process'].env;",
      'class A { #x = 1; constructor(x) { this.x = x; } }',
      "class B extends A { constructor() { super(1); } }",
      "const label = typeof process === 'undefined' ? '' : process.platform + new B().constructor.name;",
      "const pick = (o, k) => o[k] ?? o['a' + k];",
      'export default { ingest: (ctx) => ctx.fetch(pick(data, label) + env.HOME + readFile) };',
    ].join('\n'),
    'data.json': '{}',
    'cli.mjs': FETCH,
  });
  assert.equal(ok, true, JSON.stringify(findings));
  assert.deepEqual(warnings.map((w) => w.file), ['cli.mjs']);
});

test('an import that climbs out of the plugin and back in makes every file count as loaded', () => {
  // Installed as plugins.local/plugin, this loads the bad.mjs beside index.mjs, not plugin/bad.mjs.
  for (const name of ['plugin', 'a', 'b']) {
    const result = audit({ 'index.mjs': `import '../${name}/bad.mjs';\n`, 'bad.mjs': FETCH, [`${name}/bad.mjs`]: OK });
    assert.ok(failedFiles(result).includes('bad.mjs'), name);
  }
});

test('a long chain of strings is read in one pass', () => {
  const started = performance.now();
  const { ok } = audit({ 'index.mjs': `export default ${"'' + ".repeat(100_000)}'';\n`, 'cli.mjs': FETCH });
  assert.equal(ok, true);
  assert.ok(performance.now() - started < 10_000);
});

test('a symlink with a .json name is not data', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-audit-reach-'));
  try {
    writeFileSync(join(dir, 'manifest.json'), '{"id":"x"}');
    writeFileSync(join(dir, 'index.mjs'), "import './alias.json';\n");
    writeFileSync(join(dir, 'bad.mjs'), FETCH);
    try { symlinkSync('bad.mjs', join(dir, 'alias.json')); } catch { return t.skip('symlinks need extra rights here'); }
    assert.deepEqual(failedFiles(auditPlugin(dir)), ['bad.mjs']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('eval and a package.json import name make every file count as loaded', () => {
  // Spelled in pieces so the HOL plugin scanner does not read this fixture as a call to eval.
  const EVAL_CALL = 'ev' + 'al(';
  const evals = audit({ 'index.mjs': `await ${EVAL_CALL}"import('./bad.mjs')");\n`, 'bad.mjs': FETCH });
  assert.deepEqual(failedFiles(evals).sort(), ['bad.mjs', 'index.mjs']);
  const mapped = audit({ 'index.mjs': "import '#bad';\n", 'package.json': '{ "imports": { "#bad": "./bad.mjs" } }', 'bad.mjs': FETCH });
  assert.deepEqual(failedFiles(mapped).sort(), ['bad.mjs', 'index.mjs']);
});

test('an unreadable load in a file outside the graph changes nothing', () => {
  const { ok, findings } = audit({ 'index.mjs': OK, 'test/smoke.mjs': 'await import(process.argv[2]);\n', 'cli.mjs': FETCH });
  assert.equal(ok, true, JSON.stringify(findings));
});

test('without a usable manifest entry every file counts as loaded', () => {
  const files = { 'index.mjs': OK, 'cli.mjs': FETCH };
  assert.deepEqual(failedFiles(audit(files, null)), ['cli.mjs']);
  assert.deepEqual(failedFiles(audit(files, { id: 'x', entry: 'gone.mjs' })), ['cli.mjs']);
  assert.deepEqual(failedFiles(audit({ ...files, 'manifest.json': '{' })), ['cli.mjs']);
});

test('commercial wording fails outside the graph too', () => {
  const { findings } = audit({ 'index.mjs': OK, 'cli.mjs': '// behind a pay' + 'wall\n' });
  assert.equal(findings.length, 1, JSON.stringify(findings));
  assert.match(findings[0].issue, /^commercial/);
  assert.equal(findings[0].file, 'cli.mjs');
});

test('node_modules, .node files and unreadable files fail outside the graph too', () => {
  for (const [file, text] of [['tools/node_modules/x/index.js', OK], ['tools/addon.node', ''], ['tools/cut.mjs', 'export default `never closed']]) {
    const { ok, findings } = audit({ 'index.mjs': OK, [file]: text });
    assert.equal(ok, false, file);
    assert.equal(findings.length, 1, JSON.stringify(findings));
  }
});
