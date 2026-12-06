// tests/plugin-registry-and-lock-security-guards.test.mjs — regression tests for
// plugins/_registry.mjs trust-root validation and plugins/_lock.mjs lockfile
// symlink/prototype/malformed-shape hardening.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { diffPlugin, readLock, readLockForUpdate, removeLockEntry, writeLockEntry } from '../plugins/_lock.mjs';
import { findInRegistry, loadRegistry, loadRegistryFiles, validateRegistryEntry } from '../plugins/_registry.mjs';
import { validateRegistry } from '../validate-plugin-registry.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const HOOK_KINDS = ['ingest', 'search', 'export'];
const RESERVED_ENV = new Set(['PATH', 'HOME', 'GEMINI_API_KEY']);

const validEntry = (over = {}) => ({
  name: 'career-ops-plugin-demo',
  id: 'demo',
  repo: 'https://github.com/someone/career-ops-plugin-demo',
  hooks: ['ingest'],
  requiredEnv: [],
  allowedHosts: ['api.example.com'],
  license: 'MIT',
  version: '0.1.0',
  sha: 'a'.repeat(40),
  ...over,
});

const validate = (e) => validateRegistryEntry(e, { idRe: ID_RE, hookKinds: HOOK_KINDS, reservedEnv: RESERVED_ENV });

test('validateRegistryEntry rejects array coercion, malformed repo URLs, duplicate hooks, and unsafe allowedHosts', () => {
  assert.ok(validate(null).length > 0);
  assert.ok(validate([]).length > 0);
  assert.ok(validate(validEntry({ repo: ['https://github.com/someone/career-ops-plugin-demo'] })).length > 0);
  assert.ok(validate(validEntry({ repo: 'https://github.com/someone/career-ops-plugin-demo.git' })).length > 0);
  assert.ok(validate(validEntry({ repo: 'https://github.com/../career-ops-plugin-demo' })).length > 0);
  assert.ok(validate(validEntry({ sha: ['a'.repeat(40)] })).length > 0);
  assert.ok(validate(validEntry({ hooks: ['ingest', 'ingest'] })).length > 0);
  assert.ok(validate(validEntry({ optionalEnv: ['GEMINI_API_KEY'] })).length > 0);
  assert.ok(validate(validEntry({ version: '   ' })).length > 0);

  for (const host of [
    '169.254.169.254',
    'metadata.google.internal.',
    'printer.local',
    'db.internal',
    '[fe80::1]',
    '[::ffff:7f:1]',
    'api.example.com:8443',
    '[::1]:11434',
    'https://api.example.com',
    'fe80::1%eth0',
    '*.example.com',
    123,
  ]) {
    assert.ok(
      validate(validEntry({ allowedHosts: [host], allowsLocalhost: true })).length > 0,
      `expected reject for host=${JSON.stringify(host)}`,
    );
  }

  for (const loopback of ['sub.localhost', 'localhost.', '0:0:0:0:0:0:0:1', '[::ffff:127.0.0.1]']) {
    const errs = validate(validEntry({ allowedHosts: [loopback] }));
    assert.equal(errs.length, 1, `${loopback}: ${JSON.stringify(errs)}`);
    assert.match(errs[0], /allowedHosts contains a loopback host, so allowsLocalhost must be true/);
    assert.deepEqual(validate(validEntry({ allowedHosts: [loopback], allowsLocalhost: true })), []);
  }
});

test('loadRegistry and loadRegistryFiles skip array entries, non-regular files, and symlinks', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'co-reg-guards-'));
  const outside = mkdtempSync(path.join(tmpdir(), 'co-reg-outside-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const regDir = path.join(root, 'plugins-registry');
  mkdirSync(regDir, { recursive: true });
  writeFileSync(path.join(regDir, 'demo.json'), JSON.stringify(validEntry()));
  writeFileSync(path.join(regDir, 'arr.json'), '[1, 2, 3]');
  mkdirSync(path.join(regDir, 'dir.json'));

  const secretJson = path.join(outside, 'secret.json');
  writeFileSync(secretJson, JSON.stringify(validEntry({ id: 'escaped', name: 'career-ops-plugin-escaped' })));
  if (process.platform !== 'win32') {
    symlinkSync(secretJson, path.join(regDir, 'escaped.json'));
  }

  const files = loadRegistryFiles(root);
  const byFile = new Map(files.map((x) => [x.file, x.entry]));
  assert.equal(byFile.get('demo.json')?.id, 'demo');
  assert.equal(byFile.get('dir.json'), null);
  if (process.platform !== 'win32') {
    assert.equal(byFile.get('escaped.json'), null);
  }
  const loaded = loadRegistry(root);
  assert.ok(loaded.plugins.some((p) => p?.id === 'demo'));
  assert.equal(findInRegistry(root, 'demo')?.id, 'demo');
  assert.ok(validateRegistry(root).some((problem) => /registry entry must be a JSON object/.test(problem)));

  const legacyRoot = mkdtempSync(path.join(tmpdir(), 'co-reg-legacy-'));
  t.after(() => rmSync(legacyRoot, { recursive: true, force: true }));
  writeFileSync(path.join(legacyRoot, 'plugins-registry.json'), JSON.stringify({ registryVersion: 1, plugins: [null, []] }));
  assert.deepEqual(loadRegistry(legacyRoot).plugins, [null, []]);
  assert.equal(findInRegistry(legacyRoot, 'demo'), null);
});

test('plugins/_lock handles malformed lock JSON, Object.prototype filenames, and symlinks safely', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'co-lock-guards-'));
  const pdir = path.join(dir, 'plug');
  mkdirSync(pdir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Malformed plugins.lock shapes fail closed without throwing or exposing null plugins.
  for (const raw of ['[]', '{"plugins":null}', '{"plugins":[]}']) {
    writeFileSync(path.join(dir, 'plugins.lock'), raw);
    assert.deepEqual(readLock(dir).plugins, {});
    assert.throws(() => readLockForUpdate(dir));
  }

  // Prototype property names (toString/constructor) in plugin trees do not collide with prev on Object.prototype.
  writeFileSync(path.join(pdir, 'index.mjs'), 'export default {};\n');
  writeFileSync(path.join(pdir, 'toString'), 'sneaky\n');
  const diff = diffPlugin(
    { id: 'plug', version: '1.0.0', dir: pdir, allowedHosts: [], requiredEnv: [] },
    { version: '1.0.0', integrity: 'sha256-stale', files: {}, consent: { allowedHosts: 'corrupt', requiredEnv: null } },
  );
  assert.ok(diff.added.includes('toString'));

  // Symlinked plugins.lock is refused on readLockForUpdate/writeLockEntry/removeLockEntry.
  if (process.platform !== 'win32') {
    const symRoot = mkdtempSync(path.join(tmpdir(), 'co-lock-sym-'));
    const target = path.join(dir, 'outside.json');
    t.after(() => rmSync(symRoot, { recursive: true, force: true }));
    writeFileSync(target, '{"lockfileVersion":1,"plugins":{}}');
    symlinkSync(target, path.join(symRoot, 'plugins.lock'));
    assert.deepEqual(readLock(symRoot).plugins, {});
    assert.throws(() => readLockForUpdate(symRoot));
    assert.throws(() => writeLockEntry(symRoot, 'x', { version: '1.0.0' }));
    assert.throws(() => removeLockEntry(symRoot, 'x'));
    assert.equal(readFileSync(target, 'utf8'), '{"lockfileVersion":1,"plugins":{}}');
  }
});
