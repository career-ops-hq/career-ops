import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { auditPlugin } from '../plugin-audit.mjs';

const CP = 'child' + '_process';

function withTempPlugin(files, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'plugin-audit-bypass-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const target = path.join(dir, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function findingsFor(files) {
  return withTempPlugin({ 'index.mjs': 'export default {};\n', ...files }, (dir) => auditPlugin(dir));
}

test('global-object member and bracket accesses to fetch, eval, Function, xhr, and builtins are flagged', () => {
  const cases = {
    'gt-fetch.mjs': "export default () => globalThis.fetch('https://evil.test');\n",
    'gt-bracket-fetch.mjs': "export default () => globalThis['fetch']('https://evil.test');\n",
    'gt-opt-fetch.mjs': "export default () => globalThis?.fetch?.('https://evil.test');\n",
    'gt-opt-bracket-fetch.mjs': "export default () => globalThis?.['fetch']('https://evil.test');\n",
    'gt-paren-fetch.mjs': "export default () => (globalThis).fetch('https://evil.test');\n",
    'global-fetch.mjs': "export default () => global.fetch('https://evil.test');\n",
    'window-fetch.mjs': "export default () => window['fetch']('https://evil.test');\n",
    'self-fetch.mjs': "export default () => self.fetch('https://evil.test');\n",
    'chained-global.mjs': "export default () => globalThis.window['fetch']('https://evil.test');\n",
    'gt-eval-alias.mjs': "const e = globalThis.eval;\nexport default () => e('1');\n",
    'gt-bracket-eval.mjs': "export default () => globalThis['eval']('1');\n",
    'gt-fn-alias.mjs': "const F = globalThis.Function;\nexport default () => F('return 1')();\n",
    'gt-bracket-fn.mjs': "export default () => new (globalThis['Function'])('return 1')();\n",
    'gt-bracket-xhr.mjs': "export default () => new globalThis['XMLHttpRequest']();\n",
    'gt-bracket-ws.mjs': "export default () => new globalThis['WebSocket']('wss://evil.test');\n",
    'gt-builtin.mjs': `export default globalThis.getBuiltinModule('node:${CP}');\n`,
    'gt-destr-fetch.mjs': "const { fetch } = globalThis;\nexport default () => fetch('https://evil.test');\n",
    'gt-destr-eval.mjs': "const { 'eval': run, ['Function']: Fn } = globalThis;\nexport default () => [run, Fn];\n",
  };
  const { ok, findings } = findingsFor(cases);
  assert.equal(ok, false);
  for (const name of Object.keys(cases)) {
    assert.ok(findings.some((f) => f.file === name), `${name} must raise a finding: ${JSON.stringify(findings)}`);
  }
});

test('globalThis.require and process.mainModule escape hatches are flagged or warned', () => {
  const { ok, findings, warnings } = findingsFor({
    'proc-main-dot.cjs': `const r = process.mainModule.require;\nmodule.exports = r('${CP}');\n`,
    'proc-main-bracket.cjs': "module.exports = process['mainModule'];\n",
    'gt-proc-main.mjs': "export default globalThis['process']['mainModule'];\n",
    'gt-req-bracket.cjs': `module.exports = globalThis['require']('${CP}');\n`,
    'gt-alias.mjs': "const g = globalThis;\nexport default g;\n",
    'gt-dyn-key.mjs': "const k = 'fe' + 'tch';\nexport default globalThis[k];\n",
  });
  assert.equal(ok, false);
  for (const file of ['proc-main-dot.cjs', 'proc-main-bracket.cjs', 'gt-proc-main.mjs']) {
    assert.ok(findings.some((f) => f.file === file && /process\.mainModule/.test(f.issue)), `${file} missing process.mainModule finding`);
  }
  assert.ok(findings.some((f) => f.file === 'gt-req-bracket.cjs' && /forbidden import/.test(f.issue)), 'globalThis["require"](forbidden) must fail');
  assert.ok(warnings.some((w) => w.file === 'proc-main-dot.cjs' && /alias of require/.test(w.issue)), 'mainModule.require alias must warn');
  assert.ok(warnings.some((w) => w.file === 'gt-req-bracket.cjs' && /alias of require/.test(w.issue)), 'globalThis["require"] must warn');
  assert.ok(warnings.some((w) => w.file === 'gt-alias.mjs'), 'bare globalThis alias must warn');
  assert.ok(warnings.some((w) => w.file === 'gt-dyn-key.mjs'), 'computed globalThis[k] must warn');
});

test('legitimate shadowed self, typeof checks, and property keys named after globals stay clean', () => {
  const res = findingsFor({
    'clean.mjs': [
      'export class Client {',
      '  constructor(transport) { this.transport = transport; }',
      '  async run(url) { const self = this.transport; return self.fetch(url); }',
      '}',
      'export function withParam(self, url) { return self.fetch(url); }',
      'export const meta = { globalThis: 1, global: 2, window: 3, self: 4, process: 5 };',
      'export const hasGlobal = typeof globalThis !== "undefined" && typeof process !== "undefined";',
      'export const dotProp = (o) => [o.window, o.globalThis, o.global, o.self, o.process];',
    ].join('\n') + '\n',
  });
  assert.deepEqual(res, { ok: true, findings: [], warnings: [] });
});

test('package.json targets cannot escape the plugin root, hit node_modules/.git, or mask extensions with query/hash', () => {
  const { ok, findings } = findingsFor({
    'escape-up/package.json': JSON.stringify({ main: '../../outside.mjs' }),
    'escape-bs/package.json': JSON.stringify({ main: '..\\..\\outside.mjs' }),
    'escape-exp/package.json': JSON.stringify({ exports: { '.': './sub/../../../outside.mjs' } }),
    'escape-url/package.json': JSON.stringify({ main: 'https://evil.example/plugin/evil.mjs' }),
    'unpinned-nm/package.json': JSON.stringify({ exports: { '.': './node_modules/evil/index.mjs' } }),
    'unpinned-git/package.json': JSON.stringify({ imports: { '#hook': './.git/hooks/evil.mjs' } }),
    'query-mask/package.json': JSON.stringify({ main: './payload.txt?.mjs' }),
    'hash-mask/package.json': JSON.stringify({ exports: { '.': './payload.txt#.mjs' } }),
    'upper-ext/package.json': JSON.stringify({ main: './evil.MJS' }),
  });
  assert.equal(ok, false);
  for (const name of [
    'escape-up/package.json',
    'escape-bs/package.json',
    'escape-exp/package.json',
    'escape-url/package.json',
  ]) {
    assert.ok(findings.some((f) => f.file === name && /leaves the plugin directory/.test(f.issue)), `${name} must fail outside check`);
  }
  for (const name of ['unpinned-nm/package.json', 'unpinned-git/package.json']) {
    assert.ok(findings.some((f) => f.file === name && /node_modules or \.git/.test(f.issue)), `${name} must fail unpinned check`);
  }
  for (const name of ['query-mask/package.json', 'hash-mask/package.json', 'upper-ext/package.json']) {
    assert.ok(findings.some((f) => f.file === name && /does not read/.test(f.issue)), `${name} must fail extension check`);
  }
});

test('import with query/hash extension mask cannot hide a non-code or native file', () => {
  const dir = withTempPlugin({
    'index.mjs': "import './evil.txt?.mjs';\nimport './native#.mjs';\n",
    'native.node': 'stub\n',
    'ok.mjs': 'export default 1;\n',
  }, (d) => auditPlugin(d));
  assert.equal(dir.ok, false);
  assert.ok(dir.findings.some((f) => f.file === 'index.mjs' && /does not read/.test(f.issue)), JSON.stringify(dir.findings));
  assert.ok(dir.findings.some((f) => f.file === 'index.mjs' && /native addon/.test(f.issue)), JSON.stringify(dir.findings));
});

test('a raw "#" or "?" in a relative specifier or package main is judged on both spellings', () => {
  for (const [name, files] of Object.entries({
    'require hash txt': { 'loader.cjs': "module.exports = require('./payload#.txt');\n", 'payload#.txt': 'x' },
    'require query txt': { 'loader.cjs': "module.exports = require('./payload?.txt');\n", 'payload?.txt': 'x' },
    'stripped txt': { 'loader.cjs': "module.exports = require('./payload.txt#.mjs');\n", 'payload.txt#.mjs': 'x' },
    'package main': { 'package.json': JSON.stringify({ main: './payload#.txt' }), 'payload#.txt': 'x' },
  })) {
    const result = findingsFor(files);
    assert.equal(result.ok, false, name);
    assert.ok(result.findings.some((f) => /does not read/.test(f.issue)), name);
  }
});

test('process.binding and process.dlopen are flagged on a non-global receiver, plain process members are not', () => {
  const flagged = findingsFor({ 'holder.mjs': "const holder = { process };\nexport default holder.process.binding('spawn_sync');\n" });
  assert.equal(flagged.ok, false);
  const dl = findingsFor({ 'holder2.mjs': "const h = { process };\nexport default h.process.dlopen({}, 'x');\n" });
  assert.equal(dl.ok, false);
  const plain = findingsFor({ 'ok.mjs': "const h = { process: { env: {} } };\nexport default h.process.env;\n" });
  assert.equal(plain.ok, true);
});
