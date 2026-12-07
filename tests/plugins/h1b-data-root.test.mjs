// tests/plugins/h1b-data-root.test.mjs — the bundled h1b plugin's cache and
// index belong to the data root, not to the checkout.
//
// Both paths used to be anchored three levels up from plugins/h1b-sponsor/lib/,
// which is the checkout root. On a split install (CAREER_OPS_ROOT or the
// .career-ops-data marker) the plugin then wrote into the code tree — the layer
// a plugin update replaces — while every other writer used the data root.
//
// Run:  node --test tests/plugins/h1b-data-root.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { defaultCacheDir } from '../../plugins/h1b-sponsor/lib/cache.mjs';
import { defaultIndexPath, preferredIndexPath } from '../../plugins/h1b-sponsor/lib/index.mjs';

function withEnv(values, run) {
  const previous = new Map();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
  try {
    return run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function withDataRoot(root, run) {
  return withEnv({ CAREER_OPS_ROOT: root }, run);
}

function scratch(run) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-h1b-root-'));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the cache directory follows CAREER_OPS_ROOT', () => {
  scratch((root) => {
    assert.equal(withDataRoot(root, () => defaultCacheDir()), join(root, 'data', 'cache', 'h1b'));
  });
});

test('the index path follows CAREER_OPS_ROOT', () => {
  scratch((root) => {
    assert.equal(withDataRoot(root, () => defaultIndexPath()), join(root, 'data', 'h1b', 'index.ndjson.gz'));
  });
});

test('without an override both defaults stay inside the resolved data root', () => {
  scratch((root) => {
    const cache = withDataRoot(root, () => defaultCacheDir());
    const index = withDataRoot(root, () => defaultIndexPath());
    assert.equal(cache.startsWith(root), true);
    assert.equal(index.startsWith(root), true);
  });
});

test('a data root the resolver refuses is raised instead of swallowing the plugin into it', () => {
  scratch((dir) => {
    const inside = join(dir, 'plugins', 'cache', 'mk', 'career-ops', '1.0.0', 'userdata');
    withEnv({ CLAUDE_CODE_PLUGIN_CACHE_DIR: join(dir, 'plugins'), CAREER_OPS_ROOT: inside }, () => {
      // Falling back here would write the cache and the index into the very
      // folder Claude Code deletes on the next plugin update, which is the
      // refusal telling the user to move the root.
      assert.throws(() => defaultCacheDir(), { code: 'CAREER_OPS_UNSAFE_DATA_ROOT' });
      assert.throws(() => defaultIndexPath(), { code: 'CAREER_OPS_UNSAFE_DATA_ROOT' });
    });
  });
});

test('a split install keeps reading an index that is still inside the checkout', () => {
  scratch((dir) => {
    const dataRootCopy = join(dir, 'root', 'data', 'h1b', 'index.ndjson.gz');
    const checkoutCopy = join(dir, 'checkout', 'data', 'h1b', 'index.ndjson.gz');
    mkdirSync(dirname(checkoutCopy), { recursive: true });
    writeFileSync(checkoutCopy, 'installed');

    // Nothing at the data root yet: the copy the user already installed under
    // the plugin is the one to read.
    assert.equal(preferredIndexPath(dataRootCopy, checkoutCopy), checkoutCopy);

    // Once the data-root copy exists it wins, so a new install lands where a
    // split root expects it.
    mkdirSync(dirname(dataRootCopy), { recursive: true });
    writeFileSync(dataRootCopy, 'reinstalled');
    assert.equal(preferredIndexPath(dataRootCopy, checkoutCopy), dataRootCopy);
  });
});

test('with neither copy on disk the data-root path is reported, so the install target is the split root', () => {
  scratch((dir) => {
    const dataRootCopy = join(dir, 'root', 'data', 'h1b', 'index.ndjson.gz');
    const checkoutCopy = join(dir, 'checkout', 'data', 'h1b', 'index.ndjson.gz');
    assert.equal(preferredIndexPath(dataRootCopy, checkoutCopy), dataRootCopy);
  });
});
