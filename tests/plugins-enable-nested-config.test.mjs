// tests/plugins-enable-nested-config.test.mjs — a `plugins:` key that is not a
// mapping must not be written over.
//
// setPluginEnabled() merges the new state into config/plugins.yml, so the read
// before the write is what keeps the user's other plugins. It checked only that
// `plugins` was an object, and an array is one: `plugins: []` stayed an array,
// `cfg.plugins[id] = {...}` set a named key on it, and yaml.dump wrote the array
// back without that key. The command reported success and the file still said
// `plugins: []`, so the plugin was never enabled and nothing said so.
//
// Absent and empty-mapping configs keep working: that is a first enable, and it
// is the reason the read is not simply refused.
//
// Run:  node --test tests/plugins-enable-nested-config.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PLUGINS = new URL('../plugins.mjs', import.meta.url).href;

function fixture(yamlText) {
  const dir = mkdtempSync(join(tmpdir(), 'co-plugins-nested-'));
  mkdirSync(join(dir, 'config'));
  const file = join(dir, 'config', 'plugins.yml');
  if (yamlText != null) writeFileSync(file, yamlText);
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const load = async () => import(`${PLUGINS}?nested=${Date.now()}-${Math.random()}`);

test('a plugins list is refused instead of silently not enabling', async (t) => {
  const f = fixture('plugins: []\n');
  t.after(f.cleanup);
  const { setPluginEnabled } = await load();

  assert.throws(
    () => setPluginEnabled(f.dir, 'demo', true),
    /plugins is not a YAML mapping/,
    'a list where the plugins mapping belongs is refused, not written over',
  );
  assert.equal(readFileSync(f.file, 'utf8'), 'plugins: []\n', 'and the file is untouched');
});

test('an absent or empty plugins mapping still takes a first enable', async (t) => {
  for (const [label, yamlText] of [
    ['absent', null],
    ['empty mapping', 'plugins: {}\n'],
    ['null', 'plugins:\n'],
  ]) {
    const f = fixture(yamlText);
    t.after(f.cleanup);
    const { setPluginEnabled } = await load();
    setPluginEnabled(f.dir, 'demo', true, { region: 'us' });
    const saved = readFileSync(f.file, 'utf8');
    assert.match(saved, /demo:/, `${label}: the plugin is written`);
    assert.match(saved, /enabled: true/, `${label}: and enabled`);
    assert.match(saved, /region: us/, `${label}: with its settings`);
  }
});

test('enabling one plugin keeps the others in the same file', async (t) => {
  const f = fixture('plugins:\n  keep-me:\n    enabled: true\n');
  t.after(f.cleanup);
  const { setPluginEnabled } = await load();
  setPluginEnabled(f.dir, 'demo', true);
  const saved = readFileSync(f.file, 'utf8');
  assert.match(saved, /keep-me:/, 'the other plugin survives the merge');
  assert.match(saved, /demo:/, 'and the new one is added');
});
