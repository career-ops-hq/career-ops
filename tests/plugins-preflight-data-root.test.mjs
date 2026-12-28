// tests/plugins-preflight-data-root.test.mjs — the preflight must read the
// config the writer will update, and only when the command will write it.
//
// `setEnabled()` writes DATA_ROOT/config/plugins.yml, but all three preflights
// passed ROOT (the checkout). With the two roots apart, that is wrong in both
// directions: a broken checkout config blocked an enable it had no part in,
// and a broken data-root config passed preflight, so `enable --confirm` wrote
// its consent pin, `add` cloned and pinned, and `remove` moved the plugin's
// files aside before the config update failed.
//
// `add` without `--confirm` never writes the activation, so its config check
// has to wait for the confirmed branch; the lock check stays unconditional.
//
// HERMETIC: enable and the refusal cases write only inside the temp data root.
// The `add` case reaches the clone step and stops at a URL that cannot resolve.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function dataRoot(yamlText) {
  const dir = mkdtempSync(join(tmpdir(), 'co-plugins-preflight-'));
  mkdirSync(join(dir, 'config'));
  if (yamlText != null) writeFileSync(join(dir, 'config', 'plugins.yml'), yamlText);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function run(dir, ...args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'plugins.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '' },
  });
  assert.equal(r.error, undefined, `plugins.mjs failed to spawn: ${r.error?.message}`);
  assert.equal(r.signal, null, `plugins.mjs was killed by ${r.signal} (timeout?)`);
  return { ...r, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

test('enable --confirm refuses the data-root config before it pins the consent', (t) => {
  const d = dataRoot('plugins: []\n');
  t.after(d.cleanup);

  const r = run(d.dir, 'enable', 'apify', '--confirm');
  assert.equal(r.status, 1, describeSpawn(r, `enable exited ${r.status}, want 1`));
  assert.match(r.all, /plugins is not a YAML mapping/, 'the unwritable config was not the reason given');
  assert.equal(readFileSync(join(d.dir, 'config', 'plugins.yml'), 'utf8'), 'plugins: []\n', 'the config was written over');
  assert.equal(existsSync(join(d.dir, 'plugins.lock')), false, 'a lock entry was written before the refusal');
});

test('an absent data-root config still takes a first enable', (t) => {
  const d = dataRoot(null);
  t.after(d.cleanup);

  const r = run(d.dir, 'enable', 'apify', '--confirm');
  assert.equal(r.status, 0, describeSpawn(r, `enable exited ${r.status}, want 0: ${r.all.slice(0, 300)}`));
  const saved = readFileSync(join(d.dir, 'config', 'plugins.yml'), 'utf8');
  assert.match(saved, /apify:/, 'the activation was not recorded in the data-root config');
  assert.match(saved, /enabled: true/, 'the plugin was not enabled');
});

test('add without --confirm does not stop on a config it will not write', (t) => {
  const d = dataRoot('plugins: []\n');
  t.after(d.cleanup);

  const r = run(d.dir, 'add', 'https://github.com/career-ops-hq/career-ops-plugin-doesnotexist',
    '--sha', '0'.repeat(40));
  assert.doesNotMatch(r.all, /plugins is not a YAML mapping/,
    'an unconfirmed install was refused for a config it never writes');
  assert.match(r.all, /Cloning/, 'the install did not reach the clone step');
  assert.equal(readFileSync(join(d.dir, 'config', 'plugins.yml'), 'utf8'), 'plugins: []\n', 'the config was written over');
});

test('add --confirm refuses the data-root config before it clones', (t) => {
  const d = dataRoot('plugins: []\n');
  t.after(d.cleanup);

  const r = run(d.dir, 'add', 'https://github.com/career-ops-hq/career-ops-plugin-doesnotexist',
    '--sha', '0'.repeat(40), '--confirm');
  assert.equal(r.status, 1, describeSpawn(r, `add --confirm exited ${r.status}, want 1`));
  assert.match(r.all, /plugins is not a YAML mapping/, 'the unwritable config was not the reason given');
  assert.doesNotMatch(r.all, /Cloning/, 'the clone ran before the refusal');
  assert.equal(existsSync(join(d.dir, 'plugins.local')), false, 'a plugin directory was created before the refusal');
});
