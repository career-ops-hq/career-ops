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
// HERMETIC: every case writes only inside the temp data root, and `git` is a
// stub on PATH that fails the fetch, so the `add` case reaches the clone step
// and stops there without touching the network or waiting on a timeout.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// A lock of its own, or readLockForUpdate falls back to the checkout's, where
// malformed JSON would stop a first enable for a reason this file is not about.
const EMPTY_LOCK = JSON.stringify({ lockfileVersion: 1, plugins: {} }, null, 2) + '\n';

function dataRoot(yamlText) {
  const dir = mkdtempSync(join(tmpdir(), 'co-plugins-preflight-'));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'plugins.lock'), EMPTY_LOCK);
  if (yamlText != null) writeFileSync(join(dir, 'config', 'plugins.yml'), yamlText);
  return {
    dir,
    lock: join(dir, 'plugins.lock'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// A `git` that refuses everything: the install reaches the clone and fails
// there, with no network and no dependence on how fast GitHub answers.
function gitStub(t) {
  const bin = mkdtempSync(join(tmpdir(), 'co-git-stub-'));
  if (process.platform === 'win32') {
    // Windows resolves `git` through PATHEXT, which lists .CMD, so a batch file
    // is what an extensionless spawn finds there; a #!/bin/sh script is not.
    writeFileSync(join(bin, 'git.cmd'), '@echo stub git: refusing to run %* 1>&2\r\n@exit /b 1\r\n');
  } else {
    const file = join(bin, 'git');
    writeFileSync(file, '#!/bin/sh\necho "stub git: refusing to run $*" >&2\nexit 1\n');
    chmodSync(file, 0o755);
  }
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  return bin;
}

function run(dir, bin, ...args) {
  const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '' };
  if (bin) env.PATH = [bin, env.PATH].filter(Boolean).join(delimiter);
  const r = spawnSync(process.execPath, [join(ROOT, 'plugins.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env,
  });
  assert.equal(r.error, undefined, `plugins.mjs failed to spawn: ${r.error?.message}`);
  assert.equal(r.signal, null, `plugins.mjs was killed by ${r.signal} (timeout?)`);
  return { ...r, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

test('enable --confirm refuses the data-root config before it pins the consent', (t) => {
  const d = dataRoot('plugins: []\n');
  t.after(d.cleanup);

  const r = run(d.dir, null, 'enable', 'apify', '--confirm');
  assert.equal(r.status, 1, describeSpawn(r, `enable exited ${r.status}, want 1`));
  assert.match(r.all, /plugins is not a YAML mapping/, 'the unwritable config was not the reason given');
  assert.equal(readFileSync(join(d.dir, 'config', 'plugins.yml'), 'utf8'), 'plugins: []\n', 'the config was written over');
  assert.equal(readFileSync(d.lock, 'utf8'), EMPTY_LOCK, 'a lock entry was written before the refusal');
});

test('an absent data-root config still takes a first enable', (t) => {
  const d = dataRoot(null);
  t.after(d.cleanup);

  const r = run(d.dir, null, 'enable', 'apify', '--confirm');
  assert.equal(r.status, 0, describeSpawn(r, `enable exited ${r.status}, want 0: ${r.all.slice(0, 300)}`));
  const saved = readFileSync(join(d.dir, 'config', 'plugins.yml'), 'utf8');
  assert.match(saved, /apify:/, 'the activation was not recorded in the data-root config');
  assert.match(saved, /enabled: true/, 'the plugin was not enabled');
});

test('add without --confirm does not stop on a config it will not write', (t) => {
  const d = dataRoot('plugins: []\n');
  t.after(d.cleanup);

  const r = run(d.dir, gitStub(t), 'add', 'https://github.com/career-ops-hq/career-ops-plugin-doesnotexist',
    '--sha', '0'.repeat(40));
  assert.doesNotMatch(r.all, /plugins is not a YAML mapping/,
    'an unconfirmed install was refused for a config it never writes');
  assert.match(r.all, /Cloning/, 'the install did not reach the clone step');
  assert.match(r.all, /stub git/, 'the clone did not run, so this case proved nothing about the preflight');
  assert.equal(r.status, 1, describeSpawn(r, `the stubbed clone exited ${r.status}, want 1`));
  assert.equal(readFileSync(join(d.dir, 'config', 'plugins.yml'), 'utf8'), 'plugins: []\n', 'the config was written over');
});

test('add --confirm refuses the data-root config before it clones', (t) => {
  const d = dataRoot('plugins: []\n');
  t.after(d.cleanup);

  const r = run(d.dir, gitStub(t), 'add', 'https://github.com/career-ops-hq/career-ops-plugin-doesnotexist',
    '--sha', '0'.repeat(40), '--confirm');
  assert.equal(r.status, 1, describeSpawn(r, `add --confirm exited ${r.status}, want 1`));
  assert.match(r.all, /plugins is not a YAML mapping/, 'the unwritable config was not the reason given');
  assert.doesNotMatch(r.all, /Cloning/, 'the clone ran before the refusal');
  assert.doesNotMatch(r.all, /stub git/, 'git was invoked before the refusal');
  assert.equal(existsSync(join(d.dir, 'plugins.local')), false, 'a plugin directory was created before the refusal');
});
