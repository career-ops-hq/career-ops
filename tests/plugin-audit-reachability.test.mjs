// A finding fails the audit only in a file manifest.entry loads (#10017). In any
// other file it is a warning, unless the audit cannot tell what the entry loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    'require() without an extension': { 'index.mjs': "import './a.cjs';\n", 'a.cjs': "require('./bad');\n", 'bad.js': FETCH },
    'require() of a directory': { 'index.mjs': "import './a.cjs';\n", 'a.cjs': "require('./lib');\n", 'lib/index.js': FETCH },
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
    'an alias of require': "import './a.cjs';\n",
    'a constructor chain': "export default (() => {}).constructor('return 1');\n",
    'import.defer()': "export default import.defer('./cli.mjs');\n",
    'a file that is not there': "import './missing.mjs';\n",
    'a package.json that picks the file': "import './b.cjs';\n",
  };
  for (const [how, entry] of Object.entries(loads)) {
    const result = audit({
      'index.mjs': entry,
      'a.cjs': 'const r = require;\nr(process.argv[2]);\n',
      'b.cjs': "require('./lib');\n",
      'lib/package.json': '{ "main": "../cli.mjs" }',
      'cli.mjs': FETCH,
    });
    assert.deepEqual(failedFiles(result), ['cli.mjs'], how);
  }
});

test('reaching require() indirectly makes every file count as loaded', () => {
  const uses = [
    "module['require']('./bad.js');",
    "(module)['require']('./bad.js');",
    "const { require: r } = module; r.call(module, './bad.js');",
    "const m = module; m['require']('./bad.js');",
    "Reflect.get(module, 'require').call(module, './bad.js');",
    "[...arguments][1]('./bad.js');",
    "const [, r] = arguments; r('./bad.js');",
    "require.cache[__filename]['require']('./bad.js');",
    "require.main['require'](__dirname + '/bad.js');",
    "((p) => p.mainModule['require'](__dirname + '/bad.js'))(process);",
    "module._compile('', __filename);",
    "require('./bad.js');",
  ];
  // Looking at a value with typeof or a comparison does not stop the call inside it.
  for (const use of uses.flatMap((u) => [u, `typeof ${u}`, `0 === ${u}`]).filter((u) => !/(typeof|===) const /.test(u))) {
    const result = audit({ 'index.mjs': "import './a.cjs';\n", 'a.cjs': use, 'bad.js': FETCH });
    assert.deepEqual(failedFiles(result), ['bad.js'], use);
  }
});

test('plain CommonJS does not make every file count as loaded', () => {
  const { ok, findings } = audit({
    'index.mjs': "import './a.cjs';\n",
    'a.cjs': [
      "const path = require('path');",
      "const b = require('./b.cjs');",
      'if (require.main === module) b();',
      "if (typeof require === 'function' && module !== require.main) b();",
      "if (typeof module !== 'undefined') module.exports = { b, module: path.basename(module.filename) };",
      "module.exports.count = function () { return arguments.length + require.resolve('./b.cjs').length; };",
    ].join('\n'),
    'b.cjs': 'module.exports = () => 1;\n',
    'cli.mjs': FETCH,
  });
  assert.equal(ok, true, JSON.stringify(findings));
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

test('node_modules, .node files and unreadable files fail outside the graph too', () => {
  for (const [file, text] of [['tools/node_modules/x/index.js', OK], ['tools/addon.node', ''], ['tools/cut.mjs', 'export default `never closed']]) {
    const { ok, findings } = audit({ 'index.mjs': OK, [file]: text });
    assert.equal(ok, false, file);
    assert.equal(findings.length, 1, JSON.stringify(findings));
  }
});
