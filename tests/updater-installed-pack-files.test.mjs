// tests/updater-installed-pack-files.test.mjs — the updater's reader of
// templates.lock (#5951). The locks are written by the real installer, so a
// change to the lock's format that the updater cannot read fails here. The
// overwrite itself, under `apply --force`, is run in
// updater-apply-e2e-pack-files.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { installPack } from '../lib/templates-install.mjs';
import { checkoutSystemPathsBatched, installedPackFiles, protectedPackFiles, staleSystemFiles, symlinkedPackCollision } from '../update-system.mjs';
import { hermeticGitRunner } from './helpers.mjs';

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
// A path that exists only where letter case is ignored.
const mkProbe = () => { const d = mk(); writeFileSync(join(d, 'probe'), ''); return join(d, 'PROBE'); };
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

// Some volumes (a Windows RAM disk, say) cannot answer the native lookup.
test('a volume where the native realpath fails still protects its packs', () => {
  const root = checkout();
  install(root, root);
  const native = realpathSync.native;
  realpathSync.native = () => { throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' }); };
  try {
    assert.deepEqual(installedPackFiles({ root, dataRoot: root }), [FILE]);
  } finally {
    realpathSync.native = native;
  }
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

test('a symlinked lock is read, and one that leads nowhere stops the update instead of reading as empty', { skip: process.platform === 'win32' }, () => {
  const root = checkout();
  install(root, root);
  const lock = join(root, 'templates.lock');
  const store = join(mk(), 'packs.json');
  writeFileSync(store, readFileSync(lock));
  rmSync(lock);
  symlinkSync(store, lock);
  assert.deepEqual(installedPackFiles({ root, dataRoot: root }), [FILE]);
  rmSync(store);
  assert.throws(() => installedPackFiles({ root, dataRoot: root }), /templates\.lock could not be read .*Refusing to update/);
});

// The updater's own checkout, against a target that ships `shipped`, over a
// checkout where the pack file is installed and gitignored.
function checkoutOver(shipped) {
  const dir = mk();
  const g = hermeticGitRunner(dir, { stdio: ['pipe', 'pipe', 'pipe'] });
  const put = (rel, body) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); };
  g('init', '-q', '-b', 'main', '.');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  put('.gitignore', 'templates/*/\n');
  put('templates/base.html', 'base\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('checkout', '-q', '-b', 'target');
  put('templates/base.html', 'new base\n');
  put(shipped, 'upstream\n');
  g('add', '-f', 'templates/base.html', shipped);
  g('commit', '-qm', 'target');
  g('checkout', '-q', 'main');
  put(FILE, 'mine\n');
  const upstream = g('ls-tree', '-r', '--name-only', 'target').split('\n').map((f) => f.trim()).filter(Boolean);
  const { existing, aliases } = protectedPackFiles([FILE], upstream, dir);
  const run = () => checkoutSystemPathsBatched(['templates/'], [...existing, ...aliases], upstream, 'target', { git: g });
  return { run, read: (rel) => readFileSync(join(dir, rel), 'utf8'), aliases };
}

test('a target that ships the installed file itself leaves it alone and updates the rest', () => {
  const c = checkoutOver(FILE);
  c.run();
  assert.equal(c.read(FILE), 'mine\n');
  assert.equal(c.read('templates/base.html'), 'new base\n');
});

test('a target that ships a file in place of the pack folder is refused', () => {
  const c = checkoutOver('templates/demo');
  assert.throws(c.run, /Cannot check out templates\/: .*templates\/demo as a file/);
  assert.equal(c.read(FILE), 'mine\n');
  assert.equal(c.read('templates/base.html'), 'base\n');
});

test('a target that ships a folder in place of the installed file is refused', () => {
  const c = checkoutOver(`${FILE}/index.html`);
  assert.throws(c.run, /Cannot check out templates\/: .*stands in its place/);
  assert.equal(c.read(FILE), 'mine\n');
});

test('a target that spells the pack folder as a file in another letter case is refused', () => {
  const c = checkoutOver('templates/DEMO');
  assert.throws(c.run, /Cannot check out templates\/: /);
  assert.equal(c.read(FILE), 'mine\n');
});

test('a target that spells the installed file in another letter case leaves it alone', (t) => {
  const shipped = 'templates/demo/CV-TEMPLATE.plain.html';
  const c = checkoutOver(shipped);
  if (!existsSync(mkProbe())) { t.skip('case-sensitive filesystem'); return; }
  assert.deepEqual(c.aliases, [shipped]);
  c.run();
  assert.equal(c.read(FILE), 'mine\n');
});

test('a path that reaches the installed file through a symlinked folder is protected with it', { skip: process.platform === 'win32' }, () => {
  const root = checkout();
  mkdirSync(join(root, 'templates/demo'));
  writeFileSync(join(root, FILE), 'mine');
  symlinkSync('demo', join(root, 'templates/old'));
  const other = FILE.replace('demo', 'old');
  assert.deepEqual(protectedPackFiles([FILE], [other, 'templates/none.html'], root), { existing: [FILE], aliases: [other] });
});

// Git replaces a symlinked folder with a real one when it writes below it, so
// the pack file would vanish from its path without its own path being written.
test('a symlinked folder above a pack file is refused only when the target writes there', { skip: process.platform === 'win32' }, () => {
  for (const link of ['templates/demo', 'templates']) {
    const root = mk();
    const real = mk();
    const inside = FILE.slice(link.length + 1);
    mkdirSync(dirname(join(real, inside)), { recursive: true });
    writeFileSync(join(real, inside), 'mine');
    mkdirSync(dirname(join(root, link)), { recursive: true });
    symlinkSync(real, join(root, link));
    assert.match(symlinkedPackCollision([FILE], [FILE], [FILE, `${link}/new.html`], root), new RegExp(`^Cannot check out ${link}/new\\.html: `));
    assert.equal(symlinkedPackCollision([FILE], [FILE], [FILE, 'modes/x.md'], root), null);
  }
  const plain = checkout();
  mkdirSync(join(plain, 'templates/demo'));
  writeFileSync(join(plain, FILE), 'mine');
  assert.equal(symlinkedPackCollision([FILE], [FILE], ['templates/demo/new.html'], plain), null);
});

test('a pack file that is not on disk is not protected, so a release can still ship it', () => {
  const root = checkout();
  assert.deepEqual(protectedPackFiles([FILE], [FILE], root), { existing: [], aliases: [] });
});

test('a pack folder the user replaced with a file holds nothing to protect', () => {
  const root = checkout();
  writeFileSync(join(root, dirname(FILE)), 'mine');
  assert.deepEqual(protectedPackFiles([FILE], [FILE], root), { existing: [], aliases: [] });
});

test('an installed file is never pruned as stale, even where upstream once shipped that path', () => {
  const stale = (userPaths) => staleSystemFiles([FILE, 'templates/gone.html'], ['VERSION'], ['templates/'], userPaths);
  assert.deepEqual(stale([]), [FILE, 'templates/gone.html']);
  assert.deepEqual(stale([FILE]), ['templates/gone.html']);
});

// The updater loads these two from git into a folder of their own, before the
// first update that brings the installer has checked anything out (#5951).
test('the modules the installer locks with import only node builtins', () => {
  for (const file of ['dir-lock.mjs', 'lock-path.mjs']) {
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
    const imported = [...source.matchAll(/^import\b[^;]*?from\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] || m[2]);
    assert.ok(imported.length > 0, file);
    assert.deepEqual(imported.filter((name) => !isBuiltin(name)), [], file);
  }
});
