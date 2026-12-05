import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parseRepoArg, scaffoldNew, validateInstall } from '../plugin-install.mjs';

function makeValidPlugin(dir, id = 'demo') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      id,
      name: id,
      version: '0.1.0',
      apiVersion: 1,
      description: 'Valid demo plugin',
      humanInTheLoop: true,
      hooks: ['ingest'],
      requiredEnv: [],
      allowedHosts: [],
      entry: 'index.mjs',
    }),
  );
  writeFileSync(path.join(dir, 'index.mjs'), 'export default { async ingest() { return []; } };\n');
  writeFileSync(path.join(dir, 'README.md'), '# Demo\n');
  writeFileSync(path.join(dir, 'LICENSE'), 'MIT\n');
}

test('parseRepoArg rejects non-string inputs and dot/traversal owners', () => {
  for (const bad of [
    null,
    undefined,
    123,
    'https://github.com/../career-ops-plugin-foo',
    'https://github.com/./career-ops-plugin-foo',
    '../career-ops-plugin-foo',
    './career-ops-plugin-foo',
  ]) {
    assert.throws(() => parseRepoArg(bad), /refusing non-GitHub\/unsafe repo/);
  }
  assert.deepEqual(parseRepoArg('acme/career-ops-plugin-helper'), {
    url: 'https://github.com/acme/career-ops-plugin-helper',
    id: 'helper',
  });
});

test('validateInstall validates in place without renaming into shared tmpdir', () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'co-plugin-test-'));
  try {
    // Non-matching directory basename (just like mkdtempSync output `co-plugin-XXXXXX`)
    const pluginDir = mkdtempSync(path.join(scratch, 'co-plugin-'));
    const siblingTarget = path.join(scratch, 'demo');
    makeValidPlugin(pluginDir, 'demo');

    const res = validateInstall(pluginDir, 'demo');
    assert.equal(res.ok, true, JSON.stringify(res.problems));
    assert.equal(res.dir, pluginDir, 'must validate in place without renaming into parent dir');
    assert.equal(lstatSync(siblingTarget, { throwIfNoEntry: false }), undefined, 'must not create sibling named after id');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('validateInstall rejects symlinked data files, symlinked directories, and symlinked roots', (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'co-plugin-sym-'));
  try {
    const outsideSecret = path.join(scratch, 'secret.txt');
    writeFileSync(outsideSecret, 'TOP_SECRET\n');

    const pluginFileSym = path.join(scratch, 'plugin-file-sym');
    makeValidPlugin(pluginFileSym, 'symtest');
    try {
      // Non-code extension (.txt/.json) is skipped by plugin-audit's JS scan, so install itself must block symlinks.
      symlinkSync(outsideSecret, path.join(pluginFileSym, 'leak.json'));
    } catch (err) {
      if (err?.code === 'EPERM') {
        t.skip('symlinks require elevated privileges on this Windows host');
        return;
      }
      throw err;
    }

    const fileRes = validateInstall(pluginFileSym, 'symtest');
    assert.equal(fileRes.ok, false);
    assert.ok(fileRes.problems.some((p) => /symlink/i.test(p) && /leak\.json/.test(p)), JSON.stringify(fileRes.problems));

    const outsideDir = path.join(scratch, 'outside-dir');
    mkdirSync(outsideDir);
    writeFileSync(path.join(outsideDir, 'x.txt'), 'secret');

    const pluginDirSym = path.join(scratch, 'plugin-dir-sym');
    makeValidPlugin(pluginDirSym, 'symtest');
    symlinkSync(outsideDir, path.join(pluginDirSym, 'linked-dir'));
    const dirRes = validateInstall(pluginDirSym, 'symtest');
    assert.equal(dirRes.ok, false);
    assert.ok(dirRes.problems.some((p) => /symlink/i.test(p) && /linked-dir/.test(p)), JSON.stringify(dirRes.problems));

    const rootLink = path.join(scratch, 'root-link');
    const cleanTarget = path.join(scratch, 'clean-target');
    makeValidPlugin(cleanTarget, 'symtest');
    symlinkSync(cleanTarget, rootLink);
    const rootRes = validateInstall(rootLink, 'symtest');
    assert.equal(rootRes.ok, false);
    assert.ok(rootRes.problems.some((p) => /non-symlink directory/i.test(p)), JSON.stringify(rootRes.problems));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('scaffoldNew refuses pre-existing dangling symlinks at destination', (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'co-scaffold-sym-'));
  try {
    const dataRoot = path.join(scratch, 'data');
    mkdirSync(path.join(dataRoot, 'plugins.local'), { recursive: true });
    const destLink = path.join(dataRoot, 'plugins.local', 'demo');
    try {
      symlinkSync(path.join(scratch, 'nonexistent-target'), destLink);
    } catch (err) {
      if (err?.code === 'EPERM') {
        t.skip('symlinks require elevated privileges on this Windows host');
        return;
      }
      throw err;
    }

    assert.throws(() => scaffoldNew(dataRoot, 'demo'), /already exists/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
