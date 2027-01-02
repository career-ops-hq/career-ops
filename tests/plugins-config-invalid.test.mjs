// tests/plugins-config-invalid.test.mjs
// `node plugins.mjs list` and `run` must not treat a broken config/plugins.yml
// as "every plugin is off". Scan keeps the fail-open reader.
//
// Run: node --test tests/plugins-config-invalid.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'plugins.mjs');

// A tab in the indent. js-yaml 4 and 5 both reject it. A bare `: value`
// parses on js-yaml 5, so it is not a portable broken fixture.
const BROKEN = 'plugins:\n  notion:\n\tenabled: true\n';

function dataRoot(body) {
  const root = mkdtempSync(join(tmpdir(), 'plugins-cfg-'));
  mkdirSync(join(root, 'config'));
  if (body != null) writeFileSync(join(root, 'config', 'plugins.yml'), body);
  return root;
}

function run(root, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: root, NO_COLOR: '1' },
  });
}

test('list exits 1 on broken plugins.yml and does not call the plugins disabled', () => {
  const root = dataRoot(BROKEN);
  try {
    const result = run(root, ['list']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /config\/plugins\.yml/);
    assert.match(result.stderr, /node plugins\.mjs list/);
    assert.doesNotMatch(result.stdout, /disabled/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run exits 1 on the same broken file before it starts a plugin', () => {
  const root = dataRoot(BROKEN);
  try {
    const result = run(root, ['run', 'notion']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /config\/plugins\.yml/);
    assert.match(result.stderr, /not the same as every plugin being off/);
    assert.doesNotMatch(result.stderr, /Specify one|missing env|unreadable, ignoring/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const body of ['plugins: []\n', 'plugins:\n  notion: []\n']) {
  test(`list and run reject invalid nested mappings: ${JSON.stringify(body)}`, () => {
    const root = dataRoot(body);
    try {
      for (const args of [['list'], ['run', 'notion']]) {
        const result = run(root, args);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.match(result.stderr, /must be a YAML mapping/);
        assert.doesNotMatch(result.stdout, /disabled/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const body of ['plugins:\n', 'plugins: null\n', 'plugins:\n  notion:\n', 'plugins:\n  notion: null\n']) {
  test(`list and run accept empty sections: ${JSON.stringify(body)}`, () => {
    const root = dataRoot(body);
    try {
      assert.equal(run(root, ['list']).status, 0);
      const result = run(root, ['run', 'notion', 'export']);
      assert.match(result.stderr + result.stdout, /disabled|not enabled/i);
      assert.doesNotMatch(result.stderr, /must be a YAML mapping/);
      assert.equal(readFileSync(join(root, 'config', 'plugins.yml'), 'utf8'), body);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

for (const body of ['text\n', 'plugins: []\n', 'plugins:\n  notion: []\n']) {
  test(`read diagnostic excludes write refusal: ${JSON.stringify(body)}`, () => {
    const root = dataRoot(body);
    try {
      const result = run(root, ['list']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /YAML mapping/);
      assert.doesNotMatch(result.stderr, /plugins\.yml: config\/plugins\.yml|refusing to overwrite|Nothing was changed|changed\.\./);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('malformed sibling prevents enable trust changes and removal of a local plugin', () => {
  const body = 'plugins:\n  notion:\n    enabled: true\n  broken: []\n';
  const root = dataRoot(body);
  try {
    const plugin = join(root, 'plugins.local', 'demo');
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, 'manifest.json'), JSON.stringify({ id: 'demo', name: 'demo', version: '1.0.0', description: 'fixture', hooks: ['scan'], requiredEnv: [], allowedHosts: [] }));
    writeFileSync(join(plugin, 'index.mjs'), 'export default {};\n');
    const pin = join(root, 'plugins.lock');
    const before = JSON.stringify({ lockfileVersion: 1, plugins: { notion: { integrity: 'old-pin' }, demo: { integrity: 'demo-pin' } } });
    writeFileSync(pin, before);
    const enabled = run(root, ['enable', 'notion', '--confirm']);
    assert.equal(enabled.status, 1);
    assert.match(enabled.stderr, /plugins.broken must be a YAML mapping/);
    assert.equal(existsSync(pin) ? readFileSync(pin, 'utf8') : null, before);
    const removed = run(root, ['remove', 'demo']);
    assert.equal(removed.status, 1);
    assert.match(removed.stderr, /plugins.broken must be a YAML mapping/);
    assert.equal(existsSync(join(plugin, 'index.mjs')), true);
    assert.equal(readFileSync(join(root, 'config', 'plugins.yml'), 'utf8'), body);
    assert.equal(readFileSync(pin, 'utf8'), before);
    const added = run(root, ['add', 'https://github.com/example/career-ops-plugin-demo', '--sha', 'a'.repeat(40), '--confirm']);
    assert.equal(added.status, 1);
    assert.match(added.stderr, /plugins.broken must be a YAML mapping/);
    assert.doesNotMatch(added.stdout, /Cloning/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('list still prints plugins when the file is valid', () => {
  const root = dataRoot('plugins:\n  notion:\n    enabled: false\n');
  try {
    const result = run(root, ['list']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Discovered plugins/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('list still works when plugins.yml is absent', () => {
  const root = dataRoot(null);
  try {
    const result = run(root, ['list']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Discovered plugins/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('list exits 1 when config/ cannot be searched, instead of calling every plugin off', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const root = dataRoot('plugins:\n  notion:\n    enabled: true\n');
  chmodSync(join(root, 'config'), 0o600);
  try {
    const result = run(root, ['list']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /config\/plugins\.yml could not be read/);
    assert.doesNotMatch(result.stdout, /disabled/);
  } finally {
    chmodSync(join(root, 'config'), 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test('scan still fail-opens a broken plugins file', async () => {
  const root = dataRoot(BROKEN);
  try {
    const { loadPluginConfig } = await import(pathToFileURL(join(ROOT, 'plugins', '_engine.mjs')).href);
    const cfg = await loadPluginConfig(root);
    assert.deepEqual(cfg, {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
