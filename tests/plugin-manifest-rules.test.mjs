// tests/plugin-manifest-rules.test.mjs — what plugins/_engine.mjs refuses in a
// plugin's manifest.json: anything that submits an application, reads a core
// secret, reaches an undeclared host, or loads a file outside the plugin. Host
// spellings: tests/plugin-engine-ssrf-guards.test.mjs.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { discoverPlugins, validateManifest } from '../plugins/_engine.mjs';

const root = mkdtempSync(join(tmpdir(), 'co-plugin-manifest-'));
const dir = join(root, 'demo');
mkdirSync(dir);
const warnings = [];
const realWarn = console.warn;
before(() => { console.warn = (line) => warnings.push(line); });
after(() => { console.warn = realWarn; rmSync(root, { recursive: true, force: true }); });

const MANIFEST = {
  id: 'demo', apiVersion: 1, description: 'one line', hooks: ['ingest'],
  requiredEnv: ['DEMO_TOKEN'], allowedHosts: ['api.example.com'], humanInTheLoop: true,
};
const accept = (changes = {}) => {
  const manifest = validateManifest({ ...MANIFEST, ...changes }, dir, 'demo');
  assert.ok(manifest, warnings.at(-1));
  return manifest;
};
/** The manifest is refused, and for the reason under test. */
const refuse = (changes, reason) => {
  warnings.length = 0;
  assert.equal(validateManifest({ ...MANIFEST, ...changes }, dir, 'demo'), null, JSON.stringify(changes));
  assert.match(warnings.join('\n'), reason, JSON.stringify(changes));
};

test('a manifest that follows the rules is accepted, and entry defaults to index.mjs', () => {
  const manifest = accept();
  assert.equal(manifest.entry, 'index.mjs');
  assert.equal(manifest.dir, dir);
  assert.deepEqual(manifest.requiredEnv, ['DEMO_TOKEN']);
  accept({ requiredEnv: [], allowedHosts: [] });
});

test('a plugin cannot submit applications or take the human out of the loop', () => {
  refuse({ hooks: ['apply'] }, /unknown hook "apply"/);
  refuse({ hooks: ['ingest', 'submit'] }, /unknown hook "submit"/);
  refuse({ humanInTheLoop: false }, /humanInTheLoop must be true/);
  refuse({ humanInTheLoop: undefined }, /humanInTheLoop must be true/);
});

test('a plugin cannot ask for a core secret', () => {
  for (const name of ['GEMINI_API_KEY', 'AWS_SECRET_ACCESS_KEY']) {
    refuse({ requiredEnv: [name] }, /reserved var/);
    refuse({ optionalEnv: [name] }, /reserved var/);
  }
});

test('a plugin that holds a key or uses localhost must list its hosts', () => {
  refuse({ allowedHosts: [] }, /non-empty allowedHosts/);
  refuse({ requiredEnv: [], allowedHosts: [], allowsLocalhost: true }, /allowsLocalhost requires/);
  refuse({ allowedHosts: ['10.0.0.1'] }, /not IP literals/);
  refuse({ allowedHosts: ['metadata.google.internal'] }, /metadata\/internal hosts/);
});

test('the id is the directory name, and the apiVersion is one the engine knows', () => {
  refuse({ id: 'other' }, /must equal directory name/);
  refuse({ apiVersion: 2 }, /unsupported apiVersion/);
});

test('entry and skill stay inside the plugin directory', (t) => {
  refuse({ entry: '../../scan.mjs' }, /escapes the plugin directory/);
  writeFileSync(join(root, 'outside.md'), '# outside\n');
  refuse({ skill: '../outside.md' }, /escapes the plugin directory/);

  writeFileSync(join(root, 'outside.mjs'), 'export default {};');
  mkdirSync(join(root, 'outside-dir'));
  try {
    symlinkSync(join(root, 'outside.mjs'), join(dir, 'linked-entry.mjs'));
    symlinkSync(join(root, 'outside.md'), join(dir, 'linked-skill.md'));
    symlinkSync(join(root, 'outside-dir'), join(dir, 'linked-dir'), 'dir');
  } catch (err) {
    t.skip(`this file system has no symlinks: ${err.message}`);
    return;
  }
  refuse({ entry: 'linked-entry.mjs' }, /escapes the plugin directory/);
  refuse({ skill: 'linked-skill.md' }, /escapes the plugin directory/);
  refuse({ entry: 'linked-dir/not-there-yet.mjs' }, /escapes the plugin directory/);
});

test('a manifest.json that does not parse skips that plugin and keeps the others', () => {
  const plugins = join(root, 'plugins');
  for (const [id, manifest] of [['broken', '{ not valid json'], ['demo', JSON.stringify(MANIFEST)]]) {
    mkdirSync(join(plugins, id), { recursive: true });
    writeFileSync(join(plugins, id, 'manifest.json'), manifest);
  }
  warnings.length = 0;
  assert.deepEqual(discoverPlugins([plugins, join(root, 'no-such-folder')]).map(({ id }) => id), ['demo']);
  assert.match(warnings.join('\n'), /broken: skipping — manifest\.json is invalid JSON/);
});
