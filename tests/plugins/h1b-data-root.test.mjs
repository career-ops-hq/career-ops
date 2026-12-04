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
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { defaultCacheDir } from '../../plugins/h1b-sponsor/lib/cache.mjs';
import { defaultIndexPath } from '../../plugins/h1b-sponsor/lib/index.mjs';

function withDataRoot(root, run) {
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
  }
}

test('the cache directory follows CAREER_OPS_ROOT', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-h1b-root-'));
  try {
    assert.equal(withDataRoot(root, () => defaultCacheDir()), join(root, 'data', 'cache', 'h1b'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the index path follows CAREER_OPS_ROOT', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-h1b-root-'));
  try {
    assert.equal(withDataRoot(root, () => defaultIndexPath()), join(root, 'data', 'h1b', 'index.ndjson.gz'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('without an override both defaults stay inside the resolved data root', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-h1b-root-'));
  try {
    const cache = withDataRoot(root, () => defaultCacheDir());
    const index = withDataRoot(root, () => defaultIndexPath());
    assert.equal(cache.startsWith(root), true);
    assert.equal(index.startsWith(root), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});