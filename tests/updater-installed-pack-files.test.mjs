// tests/updater-installed-pack-files.test.mjs — the updater's reader of
// templates.lock (#5951). The locks are written by the real installer, so a
// change to the lock's format that the updater cannot read fails here. The
// overwrite itself, under `apply --force`, is run in
// updater-apply-e2e-guards.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { installPack } from '../lib/templates-install.mjs';
import { installedPackFiles, staleSystemFiles } from '../update-system.mjs';

const SHA = 'b'.repeat(40);
const CV = '<html><body><h1>{{NAME}}</h1><h2>{{SECTION_EXPERIENCE}}</h2>{{EXPERIENCE}}<h2>{{SECTION_EDUCATION}}</h2>{{EDUCATION}}</body></html>';
const FILE = 'templates/demo/cv-template.plain.html';

const tmp = [];
const mk = () => { const d = mkdtempSync(join(tmpdir(), 'co-pack-files-')); tmp.push(d); return d; };
test.after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

function clonePack() {
  const dir = mk();
  const files = {
    'pack.json': JSON.stringify({
      packVersion: 1, id: 'demo', name: 'career-ops-template-demo', displayName: 'Demo', description: 'd',
      author: 'a', license: 'MIT', version: '0.1.0',
      templates: [{
        id: 'plain', displayName: 'Plain', kind: 'cv', ats: true, atsRisk: 'none',
        files: { cv: 'templates/cv-template.plain.html' }, previews: { cv: 'previews/a.png' },
      }],
    }),
    'templates/cv-template.plain.html': CV,
    'previews/a.png': 'x',
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}
const install = (root, lockRoot) => installPack(root, {
  repoUrl: 'https://github.com/someone/career-ops-template-demo', sha: SHA, clone: clonePack, lockRoot,
});
const checkout = () => { const d = mk(); mkdirSync(join(d, 'templates')); return d; };

test('the files an install recorded are found, with the data root in the checkout or apart from it', () => {
  const root = checkout();
  install(root, root);
  assert.deepEqual(installedPackFiles({ root, dataRoot: root }), [FILE]);

  const other = checkout();
  const dataRoot = mk();
  install(other, dataRoot);
  assert.deepEqual(installedPackFiles({ root: other, dataRoot }), [FILE]);
});

test('packs another checkout installed are not this one\'s', () => {
  const dataRoot = mk();
  install(checkout(), dataRoot);
  assert.deepEqual(installedPackFiles({ root: checkout(), dataRoot }), []);
});

// macOS and Windows open one folder under any letter case, so the lock can hold
// a spelling the updater was not started with.
test('a checkout recorded in another letter case is still this one', (t) => {
  const root = checkout();
  const dataRoot = mk();
  const other = join(dirname(root), basename(root).toUpperCase());
  if (!existsSync(other)) { t.skip('case-sensitive filesystem'); return; }
  install(other, dataRoot);
  assert.deepEqual(installedPackFiles({ root, dataRoot }), [FILE]);
});

test('no templates.lock means no installed files', () => {
  const root = checkout();
  assert.deepEqual(installedPackFiles({ root, dataRoot: root }), []);
});

test('a lock path that is not a file in its own pack folder is ignored', () => {
  const root = checkout();
  const files = Object.fromEntries([FILE, 'update-system.mjs', 'templates/demo/../cv-template.html', 'templates/demo/', 'templates/other/x.html'].map((f) => [f, 'sha256-x']));
  const packs = { demo: { files }, '..': { files: { 'templates/../scan.mjs': 'sha256-x' } } };
  writeFileSync(join(root, 'templates.lock'), JSON.stringify({ lockfileVersion: 1, checkouts: { '.': packs } }));
  assert.deepEqual(installedPackFiles({ root, dataRoot: root }), [FILE]);
});

test('a lock that cannot be read stops the update instead of reading as empty', () => {
  for (const text of ['{ not json', '[]', '{}', '{"checkouts":{".":null}}', '{"checkouts":{".":{"demo":{}}}}']) {
    const root = checkout();
    writeFileSync(join(root, 'templates.lock'), text);
    assert.throws(() => installedPackFiles({ root, dataRoot: root }), /templates\.lock .*Refusing to update/, text);
  }
});

test('an installed file is never pruned as stale, even where upstream once shipped that path', () => {
  const stale = (userPaths) => staleSystemFiles([FILE, 'templates/gone.html'], ['VERSION'], ['templates/'], userPaths);
  assert.deepEqual(stale([]), [FILE, 'templates/gone.html']);
  assert.deepEqual(stale([FILE]), ['templates/gone.html']);
});
