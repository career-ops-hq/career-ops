// A torn plugins.lock must stay on disk. Treating it as an empty lock and
// writing that back would drop every other pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLock, writeLockEntry, removeLockEntry, hashPluginTree, consentSurface } from '../plugins/_lock.mjs';
import { lockGate, resolveSuccessorIds } from '../plugins/_engine.mjs';

function freshRoot() {
  return mkdtempSync(join(tmpdir(), 'co-lock-'));
}

test('two pins survive a later rewrite and no temp file is left behind', () => {
  const root = freshRoot();
  try {
    const long = 'sha256-' + 'b'.repeat(400);
    writeLockEntry(root, 'plugin-a', { integrity: 'sha256-a' });
    writeLockEntry(root, 'plugin-b', { integrity: long });
    writeLockEntry(root, 'plugin-b', { integrity: 'sha256-short' });
    const file = join(root, 'plugins.lock');
    const bytes = readFileSync(file, 'utf8');
    const parsed = JSON.parse(bytes);
    assert.equal(parsed.plugins['plugin-a'].integrity, 'sha256-a');
    assert.equal(parsed.plugins['plugin-b'].integrity, 'sha256-short');
    assert.equal(bytes.includes('sha256-a'), true);
    assert.equal(bytes.includes('b'.repeat(400)), false);
    assert.equal(bytes.endsWith('}\n'), true);
    assert.equal(readdirSync(root).some((name) => name.startsWith('.plugins.lock.')), false);
    removeLockEntry(root, 'plugin-b');
    const afterBytes = readFileSync(file, 'utf8');
    const after = JSON.parse(afterBytes);
    assert.equal(after.plugins['plugin-a'].integrity, 'sha256-a');
    assert.equal(after.plugins['plugin-b'], undefined);
    assert.equal(afterBytes.includes('sha256-a'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a torn plugins.lock is left unchanged when an update is refused', () => {
  const root = freshRoot();
  try {
    const file = join(root, 'plugins.lock');
    const torn = '{not-json';
    writeFileSync(file, torn);
    assert.throws(
      () => writeLockEntry(root, 'plugin-a', { integrity: 'sha256-a' }),
      /plugins\.lock at .* is not valid JSON, so it was left unchanged\./,
    );
    assert.equal(readFileSync(file, 'utf8'), torn);
    assert.throws(
      () => removeLockEntry(root, 'plugin-a'),
      /is not valid JSON, so it was left unchanged\./,
    );
    assert.equal(readFileSync(file, 'utf8'), torn);
    assert.deepEqual(readLock(root).plugins, {});
    assert.equal(readdirSync(root).some((name) => name.endsWith('.tmp')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a torn plugins.lock blocks load and is not rewritten', () => {
  const root = freshRoot();
  try {
    const dir = join(root, 'plugins.local', 'lp');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.mjs'), 'export default {};\n');
    const file = join(root, 'plugins.lock');
    const torn = '{not-json';
    writeFileSync(file, torn);
    const result = lockGate({
      id: 'lp', version: '1.0.0', dir, hooks: [], requiredEnv: [], allowedHosts: [],
    }, root);
    assert.equal(result.load, false);
    assert.equal(readFileSync(file, 'utf8'), torn);
    assert.equal(readdirSync(root).some((name) => name.startsWith('.plugins.lock.')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an absent plugins.lock is still pinned on first load', () => {
  const root = freshRoot();
  try {
    const dir = join(root, 'plugins.local', 'lp');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.mjs'), 'export default {};\n');
    const result = lockGate({
      id: 'lp', version: '1.0.0', dir, hooks: [], requiredEnv: [], allowedHosts: [],
    }, root);
    assert.equal(result.load, true);
    const parsed = JSON.parse(readFileSync(join(root, 'plugins.lock'), 'utf8'));
    assert.equal(typeof parsed.plugins.lp.integrity, 'string');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const bundledPlugins of [[], null, 'invalid', 1]) {
  test(`malformed bundled map blocks admission: ${JSON.stringify(bundledPlugins)}`, () => {
    const root = freshRoot();
    try {
      const dir = join(root, 'plugins', 'demo');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'manifest.json'), '{}');
      const file = join(root, 'plugins.lock');
      const body = JSON.stringify({ lockfileVersion: 1, plugins: {}, bundledPlugins });
      writeFileSync(file, body);
      assert.equal(lockGate({ id: 'demo', dir, version: '1.0.0', hooks: [], allowedHosts: [], requiredEnv: [] }, root).load, false);
      assert.equal(readFileSync(file, 'utf8'), body);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('stale re-pin cannot replace a newer installation record', () => {
  const root = freshRoot();
  try {
    const prior = { source: 'local', sha: 'a'.repeat(40), integrity: 'old' };
    const replacement = { source: 'local', sha: 'b'.repeat(40), integrity: 'new' };
    writeLockEntry(root, 'demo', prior);
    removeLockEntry(root, 'demo');
    writeLockEntry(root, 'demo', replacement);
    assert.throws(() => writeLockEntry(root, 'demo', prior, root, { expected: prior }), /stale re-pin refused/);
    assert.deepEqual(readLock(root).plugins.demo, replacement);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('automatic re-pin refuses loading after its record is replaced', () => {
  const root = freshRoot();
  try {
    const dir = join(root, 'plugins.local', 'demo');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), '{}');
    const replacement = { source: 'local', sha: 'b'.repeat(40), integrity: 'replacement' };
    const manifest = {
      id: 'demo', dir, hooks: [], allowedHosts: [], requiredEnv: [],
      get version() {
        writeLockEntry(root, 'demo', replacement);
        return '1.0.0';
      },
    };
    assert.equal(lockGate(manifest, root).load, false);
    assert.deepEqual(readLock(root).plugins.demo, replacement);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('bundled fallback preserves the local pin through registry rollback', () => {
  const root = freshRoot();
  try {
    const local = join(root, 'plugins.local', 'demo');
    const bundled = join(root, 'plugins', 'demo');
    mkdirSync(local, { recursive: true });
    mkdirSync(bundled, { recursive: true });
    mkdirSync(join(root, 'plugins-registry'));
    writeFileSync(join(local, 'manifest.json'), '{}');
    writeFileSync(join(bundled, 'manifest.json'), '{"version":"3.0.0"}');
    const manifest = { id: 'demo', dir: local, version: '1.0.0', hooks: [], allowedHosts: ['local.example'], requiredEnv: [] };
    const original = { source: 'local', repo: 'https://github.com/example/career-ops-plugin-demo', sha: 'a'.repeat(40), version: '1.0.0', ...hashPluginTree(local), consent: consentSurface(manifest) };
    writeLockEntry(root, 'demo', original);
    const registry = join(root, 'plugins-registry', 'demo.json');
    const pin = sha => writeFileSync(registry, JSON.stringify({ id: 'demo', repo: original.repo, sha, supersedesBundled: true }));
    pin('b'.repeat(40));
    assert.deepEqual([...resolveSuccessorIds(root)], []);
    assert.equal(lockGate({ ...manifest, dir: bundled, version: '3.0.0', allowedHosts: [] }, root).load, true);
    assert.deepEqual(readLock(root).plugins.demo, JSON.parse(JSON.stringify(original)));
    pin(original.sha);
    assert.deepEqual([...resolveSuccessorIds(root)], ['demo']);
    assert.equal(lockGate(manifest, root).load, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const installedSha of ['a'.repeat(40), 'b'.repeat(40), undefined]) {
  test(`automatic re-pin preserves successor provenance: ${installedSha ?? 'no sha'}`, () => {
    const root = freshRoot();
    try {
      const dir = join(root, 'plugins.local', 'demo');
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(root, 'plugins-registry'));
      const repo = 'https://github.com/example/career-ops-plugin-demo';
      const registrySha = 'a'.repeat(40);
      writeFileSync(join(root, 'plugins-registry', 'demo.json'), JSON.stringify({
        id: 'demo', repo, sha: registrySha, supersedesBundled: true,
      }));
      const manifest = { id: 'demo', version: '1.0.0', dir, hooks: [], requiredEnv: [], allowedHosts: [] };
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'demo', version: '1.0.0' }));
      const original = {
        source: 'bundled', repo,
        ...(installedSha === undefined ? {} : { sha: installedSha }),
        version: manifest.version, ...hashPluginTree(dir), consent: consentSurface(manifest),
      };
      writeLockEntry(root, 'demo', original);
      const expectedSuccessors = installedSha === registrySha ? ['demo'] : [];
      assert.deepEqual([...resolveSuccessorIds(root)], expectedSuccessors);
      manifest.version = '2.0.0';
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'demo', version: '2.0.0' }));
      assert.equal(lockGate(manifest, root).load, true);
      const saved = readLock(root).plugins.demo;
      assert.equal(saved.repo, repo);
      assert.equal(saved.sha, installedSha);
      assert.equal(Object.hasOwn(saved, 'sha'), installedSha !== undefined);
      assert.equal(saved.source, 'local');
      assert.equal(saved.version, '2.0.0');
      assert.deepEqual(saved.consent, consentSurface(manifest));
      assert.equal(saved.integrity, hashPluginTree(dir).integrity);
      assert.notEqual(saved.integrity, original.integrity);
      assert.deepEqual([...resolveSuccessorIds(root)], expectedSuccessors);
      assert.equal(lockGate(manifest, root).load, true);
      assert.deepEqual(readLock(root).plugins.demo, saved);
      // Keeping provenance must not allow a later widening to bypass consent.
      const before = readFileSync(join(root, 'plugins.lock'), 'utf8');
      manifest.allowedHosts = ['new.example.com'];
      assert.equal(lockGate(manifest, root).load, false);
      assert.equal(readFileSync(join(root, 'plugins.lock'), 'utf8'), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('a lock with no plugins map is left unchanged', () => {
  const root = freshRoot();
  try {
    const file = join(root, 'plugins.lock');
    const body = '{"lockfileVersion":1}\n';
    writeFileSync(file, body);
    assert.throws(
      () => writeLockEntry(root, 'plugin-a', { integrity: 'sha256-a' }),
      /has no plugins map, so it was left unchanged\./,
    );
    assert.equal(readFileSync(file, 'utf8'), body);
    assert.throws(
      () => removeLockEntry(root, 'plugin-b'),
      /has no plugins map, so it was left unchanged\./,
    );
    assert.equal(readFileSync(file, 'utf8'), body);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
