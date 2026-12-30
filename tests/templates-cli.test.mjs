// tests/templates-cli.test.mjs — install, list and remove for template packs
// (#5951). The clone is injected, so nothing here touches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, chmodSync, lstatSync, realpathSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tryAcquireDirLockSync } from '../lib/dir-lock.mjs';
import { installPack, removePack, installedPacks, readLock } from '../lib/templates-install.mjs';
import { runCommand } from '../templates.mjs';
import { backupPaths, runBackup } from '../backup.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SHA = 'b'.repeat(40);
const CV = '<html><body><h1>{{NAME}}</h1><h2>{{SECTION_EXPERIENCE}}</h2>{{EXPERIENCE}}<h2>{{SECTION_EDUCATION}}</h2>{{EDUCATION}}</body></html>';
const COVER = '<html><body><h1>{{NAME}}</h1><p>{{ROLE_TITLE}}</p>{{OPENING}}</body></html>';
const URL_ = 'https://github.com/someone/career-ops-template-demo';

const manifest = (over = {}) => ({
  packVersion: 1, id: 'demo', name: 'career-ops-template-demo', displayName: 'Demo', description: 'd',
  author: 'a', license: 'MIT', version: '0.1.0',
  templates: [{
    id: 'plain', displayName: 'Plain', kind: 'both', ats: true, atsRisk: 'none',
    files: { cv: 'templates/cv-template.plain.html', cover: 'templates/cover-letter-template.plain.html' },
    previews: { cv: 'previews/a.png', cover: 'previews/b.png' },
  }],
  ...over,
});

const tmp = [];
const mk = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmp.push(d); return d; };
// A developer's own profile override would add an outside-root warning to the backup tests.
const ambientProfile = process.env.CAREER_OPS_PROFILE;
delete process.env.CAREER_OPS_PROFILE;
test.after(() => {
  if (ambientProfile !== undefined) process.env.CAREER_OPS_PROFILE = ambientProfile;
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

function packDir(m = manifest(), files = {}) {
  const dir = mk('tpl-src-');
  const all = {
    'pack.json': JSON.stringify(m),
    'templates/cv-template.plain.html': CV,
    'templates/cover-letter-template.plain.html': COVER,
    'previews/a.png': 'x', 'previews/b.png': 'y',
    ...files,
  };
  for (const [rel, body] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}
// A clone that hands back a fresh copy of a prepared pack and records its call.
function cloner(dirFn) {
  const calls = [];
  const fn = (url, sha) => { calls.push({ url, sha }); return dirFn(); };
  fn.calls = calls;
  return fn;
}
function root(withTemplates = true) {
  const r = mk('tpl-root-');
  if (withTemplates) mkdirSync(join(r, 'templates'));
  return r;
}
// templates.lock keeps each checkout's packs under its path from the data root;
// "." is the usual case, where the checkout is the data root.
const lockJson = (packs, key = '.') => JSON.stringify({ lockfileVersion: 1, checkouts: { [key]: packs } });
const reg = (over = {}) => ({ name: 'career-ops-template-demo', id: 'demo', repo: URL_, kind: ['cv', 'cover'], themes: 1, ats: true, license: 'MIT', version: '0.1.0', sha: SHA, ...over });

test('installs only the declared files into templates/<id>/ and records a lock entry', () => {
  const r = root();
  const clone = cloner(() => packDir(manifest(), { 'templates/extra.html': 'not declared', 'README.md': 'x' }));
  const res = installPack(r, { entry: reg(), clone });
  assert.deepEqual(clone.calls, [{ url: URL_, sha: SHA }]);
  assert.deepEqual(readdirSync(join(r, 'templates', 'demo')).sort(), ['cover-letter-template.plain.html', 'cv-template.plain.html']);
  assert.equal(readFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'utf-8'), CV);
  const lock = readLock(r).packs.demo;
  assert.equal(lock.sha, SHA);
  assert.equal(lock.source, 'registry');
  assert.equal(lock.version, '0.1.0');
  assert.deepEqual(Object.keys(lock.files).sort(), ['templates/demo/cover-letter-template.plain.html', 'templates/demo/cv-template.plain.html']);
  assert.match(lock.files['templates/demo/cv-template.plain.html'], /^sha256-[0-9a-f]{64}$/);
  assert.equal(res.id, 'demo');
});

test('a pack that fails validation is refused and nothing is written', () => {
  const r = root();
  const bad = () => packDir(manifest(), { 'templates/cv-template.plain.html': CV.replace('<body>', '<body><script>x()</script>') });
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(bad) }), /failed validation[\s\S]*script-element/);
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
  assert.deepEqual(readLock(r).packs, {});
});

const MISMATCH = [
  ['version', { version: '9.9.9' }, /version/],
  ['theme count', { themes: 5 }, /themes/],
  ['ats flag', { ats: false }, /ats/],
  ['kind', { kind: ['cv'] }, /kind/],
  ['license', { license: 'Apache-2.0' }, /license: registry "Apache-2\.0", pack\.json "MIT"/],
  ['id', { id: 'other', name: 'career-ops-template-other' }, /id/],
];
test('a registry kind of ["both"] is refused for a pack that ships only a cv template', () => {
  const r = root();
  const cvOnly = () => packDir(manifest({ templates: [{ ...manifest().templates[0], kind: 'cv', files: { cv: 'templates/cv-template.plain.html' } }] }));
  assert.throws(() => installPack(r, { entry: reg({ kind: ['both'] }), clone: cloner(cvOnly) }), /kind/);
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
});

test('a checkout reached by another letter case is the same one', (t) => {
  const r = root();
  const data = mk('tpl-data-');
  const other = join(dirname(r), basename(r).toUpperCase());
  if (!existsSync(other)) { t.skip('case-sensitive filesystem'); return; }
  installPack(other, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data });
  assert.deepEqual(Object.keys(readLock(data, r).packs), ['demo']);
});

test('add creates a data root that does not exist yet before writing templates.lock', async () => {
  const e = addEnv();
  const data = join(mk('tpl-data-parent-'), 'career-ops-data');
  assert.equal(await runCommand(e.r, 'add', ['demo'], { clone: e.clone, log: e.log, lockRoot: data }), 0, e.out.join('\n'));
  assert.equal(readLock(data, e.r).packs.demo.sha, SHA);
});

test('a registry kind of ["both"] agrees with a pack whose templates cover cv and cover', () => {
  const r = root();
  installPack(r, { entry: reg({ kind: ['both'] }), clone: cloner(() => packDir()) });
  assert.equal(existsSync(join(r, 'templates', 'demo')), true);
});

for (const [label, over, re] of MISMATCH) {
  test(`a registry entry that disagrees with pack.json on ${label} is refused`, () => {
    const r = root();
    assert.throws(() => installPack(r, { entry: reg(over), clone: cloner(() => packDir()) }), re);
    assert.equal(existsSync(join(r, 'templates', 'demo')), false);
  });
}

test('a template name already claimed by a flat template is refused', () => {
  const r = root();
  writeFileSync(join(r, 'templates', 'cv-template.plain.html'), CV);
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /plain.*already/);
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
});

test('an existing templates/<id>/ the lock does not attribute to the pack is refused, even with force', () => {
  const r = root();
  mkdirSync(join(r, 'templates', 'demo'));
  writeFileSync(join(r, 'templates', 'demo', 'mine.html'), 'mine');
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true }), /not installed by templates\.mjs/);
  assert.equal(readFileSync(join(r, 'templates/demo/mine.html'), 'utf-8'), 'mine');
});

test('reinstalling needs force, and force replaces the pack cleanly', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /already installed/);
  const res = installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(() => packDir(manifest({ version: '0.2.0' }))), force: true });
  assert.equal(res.version, '0.2.0');
  assert.equal(readLock(r).packs.demo.version, '0.2.0');
});

test('a failed forced reinstall leaves the installed pack untouched', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const bad = () => packDir(manifest({ version: '0.2.0' }), { 'templates/cv-template.plain.html': CV.replace('<body>', '<body><script>x()</script>') });
  assert.throws(() => installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(bad), force: true }), /failed validation/);
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
  assert.equal(readFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'utf-8'), CV);
  // And a name collision found after validation must not cost the old install either.
  writeFileSync(join(r, 'templates', 'cv-template.other.html'), CV);
  const clash = () => packDir(manifest({ version: '0.3.0', templates: [{ ...manifest().templates[0], id: 'other', files: { cv: 'templates/cv-template.other.html', cover: 'templates/cover-letter-template.other.html' } }] }), { 'templates/cv-template.other.html': CV, 'templates/cover-letter-template.other.html': COVER });
  assert.throws(() => installPack(r, { entry: reg({ version: '0.3.0' }), clone: cloner(clash), force: true }), /already taken/);
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
  assert.equal(existsSync(join(r, 'templates/demo/cv-template.plain.html')), true);
});

test('an unregistered pack installs only with a sha, and is recorded as unverified', () => {
  const r = root();
  const res = installPack(r, { repoUrl: URL_, sha: SHA, clone: cloner(() => packDir()) });
  assert.equal(readLock(r).packs.demo.source, 'unverified');
  assert.equal(res.source, 'unverified');
  assert.throws(() => installPack(root(), { repoUrl: URL_, clone: cloner(() => packDir()) }), /40-hex/);
});

test('a repo that is not named career-ops-template-<id> or not on GitHub is refused', () => {
  assert.throws(() => installPack(root(), { repoUrl: 'https://github.com/a/other', sha: SHA, clone: cloner(() => packDir()) }), /career-ops-template-/);
  assert.throws(() => installPack(root(), { repoUrl: 'https://example.com/a/career-ops-template-x', sha: SHA, clone: cloner(() => packDir()) }), /GitHub/);
});

test('an unregistered repo URL with a dot-segment owner or repo is refused', () => {
  for (const repoUrl of ['https://github.com/../career-ops-template-x', 'https://github.com/./career-ops-template-x', 'https://github.com/a/..']) {
    assert.throws(() => installPack(root(), { repoUrl, sha: SHA, clone: cloner(() => packDir()) }), /GitHub|career-ops-template-/, repoUrl);
  }
});

test('the pack id must match the repo name for an unregistered pack', () => {
  const r = root();
  assert.throws(() => installPack(r, { repoUrl: 'https://github.com/a/career-ops-template-other', sha: SHA, clone: cloner(() => packDir()) }), /repo.*other.*demo/);
});

test('installedPacks lists packs and flags a changed or missing file', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  assert.deepEqual(installedPacks(r).map((p) => [p.id, p.modified]), [['demo', []]]);
  writeFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'edited');
  rmSync(join(r, 'templates/demo/cover-letter-template.plain.html'));
  assert.deepEqual(installedPacks(r)[0].modified.sort(), ['templates/demo/cover-letter-template.plain.html', 'templates/demo/cv-template.plain.html']);
});

test('remove deletes exactly the lock-attributed files and the empty directory, and keeps user templates', () => {
  const r = root();
  writeFileSync(join(r, 'templates', 'cv-template.mine.html'), CV);
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const res = removePack(r, 'demo');
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
  assert.equal(existsSync(join(r, 'templates', 'cv-template.mine.html')), true);
  assert.deepEqual(readLock(r).packs, {});
  assert.equal(res.removed.length, 2);
});

test('remove keeps a directory that still holds files the pack did not install', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  writeFileSync(join(r, 'templates/demo/mine.html'), 'mine');
  removePack(r, 'demo');
  assert.deepEqual(readdirSync(join(r, 'templates', 'demo')), ['mine.html']);
});

test('remove refuses a modified file without force, and force removes it', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  writeFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'edited');
  assert.throws(() => removePack(r, 'demo'), /modified[\s\S]*cv-template\.plain\.html/);
  assert.equal(existsSync(join(r, 'templates/demo/cv-template.plain.html')), true);
  removePack(r, 'demo', { force: true });
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
});

test('remove of an unknown pack is refused', () => {
  assert.throws(() => removePack(root(), 'ghost'), /not installed/);
});

test('a relative data root works: lock paths are checked against the resolved templates directory', (t) => {
  const r = root();
  // A temp directory on another drive than the checkout (C: and D: on Windows CI) has no relative path.
  const rel = relative(process.cwd(), r);
  if (isAbsolute(rel)) return t.skip(`no relative path from ${process.cwd()} to ${r}`);
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const res = installPack(rel, { entry: reg({ version: '0.2.0' }), clone: cloner(() => packDir(manifest({ version: '0.2.0' }))), force: true });
  assert.equal(res.version, '0.2.0');
  removePack(rel, 'demo');
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
});

test('remove never follows a lock path out of templates/<id>/', () => {
  const r = root();
  const victim = join(r, 'victim.txt');
  writeFileSync(victim, 'keep');
  writeFileSync(join(r, 'templates.lock'), lockJson({ demo: { files: { '../victim.txt': 'sha256-x' } } }));
  assert.throws(() => removePack(r, 'demo', { force: true }), /outside/);
  assert.equal(existsSync(victim), true);
});

test('a forced reinstall refuses, before deleting anything, when it cannot back up a locked file', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('chmod 000 does not block reads here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const f = join(r, 'templates/demo/cv-template.plain.html');
  const other = join(r, 'templates/demo/cover-letter-template.plain.html');
  chmodSync(f, 0o000);
  try {
    assert.throws(
      () => installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(() => packDir(manifest({ version: '0.2.0' }))), force: true }),
      /cannot back up[\s\S]*cv-template\.plain\.html/,
    );
    assert.equal(existsSync(f), true);
    assert.equal(existsSync(other), true);
  } finally {
    chmodSync(f, 0o644);
  }
});

test('remove treats a locked file it cannot read as modified', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('chmod 000 does not block reads here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const f = join(r, 'templates/demo/cv-template.plain.html');
  chmodSync(f, 0o000);
  try {
    assert.throws(() => removePack(r, 'demo'), /modified[\s\S]*cv-template\.plain\.html/);
    assert.equal(existsSync(f), true);
  } finally {
    chmodSync(f, 0o644);
  }
});

test('remove does not count a locked file that is already gone as modified', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  rmSync(join(r, 'templates/demo/cv-template.plain.html'));
  assert.equal(removePack(r, 'demo').id, 'demo');
});

test('remove refuses a pack id that is not a pack id, before reading any path', () => {
  // A lock entry keyed `..` would make templates/.. the pack directory, so
  // root/victim.txt would pass the templates/<id>/ bounds check.
  for (const id of ['..', '.', 'a/../..', '../x', 'Demo', '', 'a\\b']) {
    const r = root();
    const victim = join(r, 'victim.txt');
    writeFileSync(victim, 'keep');
    writeFileSync(join(r, 'templates.lock'), lockJson({ [id]: { files: { 'victim.txt': 'sha256-x' } } }));
    assert.throws(() => removePack(r, id, { force: true }), /invalid pack id/, JSON.stringify(id));
    assert.equal(readFileSync(victim, 'utf-8'), 'keep', JSON.stringify(id));
  }
  assert.throws(() => removePack(root(), 7), /invalid pack id/);
});

test('remove of a name only Object.prototype has is "not installed"', () => {
  // `constructor` is a valid pack id, and lock.packs inherits it.
  assert.throws(() => removePack(root(), 'constructor'), /not installed/);
});

test('remove never deletes through a symlinked templates/<id>', (t) => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const outside = mk('tpl-out-');
  writeFileSync(join(outside, 'cv-template.plain.html'), 'keep');
  writeFileSync(join(outside, 'cover-letter-template.plain.html'), 'keep');
  rmSync(join(r, 'templates/demo'), { recursive: true });
  try {
    symlinkSync(outside, join(r, 'templates/demo'));
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return t.skip(`cannot create symlinks here: ${err.code}`);
    throw err;
  }
  assert.throws(() => removePack(r, 'demo', { force: true }), /symlink/);
  assert.equal(readFileSync(join(outside, 'cv-template.plain.html'), 'utf-8'), 'keep');
  assert.equal(readFileSync(join(outside, 'cover-letter-template.plain.html'), 'utf-8'), 'keep');
});

test('a forced reinstall refuses a symlink in place of a locked file the new version drops', (t) => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const outside = join(mk('tpl-out-'), 'planted.html');
  writeFileSync(outside, 'keep');
  const locked = join(r, 'templates/demo/cover-letter-template.plain.html');
  rmSync(locked);
  try {
    symlinkSync(outside, locked);
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return t.skip(`cannot create symlinks here: ${err.code}`);
    throw err;
  }
  const cvOnly = () => packDir(manifest({ version: '0.2.0', templates: [{ ...manifest().templates[0], kind: 'cv', files: { cv: 'templates/cv-template.plain.html' } }] }));
  assert.throws(() => installPack(r, { entry: reg({ version: '0.2.0', kind: ['cv'] }), clone: cloner(cvOnly), force: true }), /symlink/);
  assert.equal(lstatSync(locked).isSymbolicLink(), true);
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
});

for (const live of [false, true]) {
  test(`a forced reinstall refuses a ${live ? 'live' : 'dangling'} symlink in place of a locked file`, (t) => {
    const r = root();
    installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
    const outside = join(mk('tpl-out-'), 'planted.html');
    if (live) writeFileSync(outside, 'keep');
    const locked = join(r, 'templates/demo/cv-template.plain.html');
    rmSync(locked);
    try {
      symlinkSync(outside, locked);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') return t.skip(`cannot create symlinks here: ${err.code}`);
      throw err;
    }
    assert.throws(() => installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(() => packDir(manifest({ version: '0.2.0' }))), force: true }), /symlink/);
    // Nothing was read, deleted or written: the link, its target and the lock are as they were.
    assert.equal(lstatSync(locked).isSymbolicLink(), true);
    assert.equal(existsSync(outside), live);
    if (live) assert.equal(readFileSync(outside, 'utf-8'), 'keep');
    assert.equal(readLock(r).packs.demo.version, '0.1.0');
  });
}

test('a forced reinstall never overwrites a file in templates/<id>/ the lock does not own', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const mine = join(r, 'templates/demo/cv-template.mine.html');
  writeFileSync(mine, 'user-owned');
  const entry = { ...manifest().templates[0], id: 'mine', files: { cv: 'templates/cv-template.mine.html', cover: 'templates/cover-letter-template.mine.html' } };
  const v2 = () => packDir(manifest({ version: '0.2.0', templates: [entry] }), { 'templates/cv-template.mine.html': CV, 'templates/cover-letter-template.mine.html': COVER });
  assert.throws(() => installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(v2), force: true }), /not installed by templates\.mjs|not owned/);
  assert.equal(readFileSync(mine, 'utf-8'), 'user-owned');
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
  assert.equal(readFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'utf-8'), CV);
});

test('the CLI prints usage for --help and exits 2 for an unknown command', () => {
  const h = spawnSync('node', ['templates.mjs', '--help'], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /Usage: node templates\.mjs/);
  const bad = spawnSync('node', ['templates.mjs', 'frobnicate'], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(bad.status, 2);
});

test('available and list answer with a zero exit against a scratch root', async () => {
  // A scratch root and an injected log: the shipped registry and a developer's
  // own templates.lock must not decide whether this passes.
  const e = addEnv();
  assert.equal(await runCommand(e.r, 'list', [], { log: e.log }), 0);
  assert.equal(await runCommand(e.r, 'available', [], { log: e.log }), 0);
  assert.ok(e.out.some((l) => /demo/.test(l)), e.out.join('\n'));
  assert.equal(await runCommand(e.r, 'add', ['demo'], { clone: e.clone, log: e.log }), 0);
  e.out.length = 0;
  assert.equal(await runCommand(e.r, 'list', [], { log: e.log }), 0);
  assert.ok(e.out.some((l) => /demo/.test(l)), e.out.join('\n'));
});

test('templates.lock lives under lockRoot while the pack files stay under root', async () => {
  const e = addEnv();
  const data = mk('tpl-data-');
  assert.equal(await runCommand(e.r, 'add', ['demo'], { clone: e.clone, log: e.log, lockRoot: data }), 0);
  assert.equal(existsSync(join(e.r, 'templates', 'demo', 'cv-template.plain.html')), true);
  assert.equal(existsSync(join(e.r, 'templates.lock')), false);
  assert.equal(readLock(data, e.r).packs.demo.sha, SHA);
  assert.deepEqual(installedPacks(e.r, { lockRoot: data }).map((p) => [p.id, p.modified]), [['demo', []]]);
  assert.equal(await runCommand(e.r, 'remove', ['demo'], { log: e.log, lockRoot: data }), 0);
  assert.equal(existsSync(join(e.r, 'templates', 'demo', 'cv-template.plain.html')), false);
  assert.deepEqual(readLock(data, e.r).packs, {});
});

test('the CLI reads templates.lock from the data root (CAREER_OPS_ROOT)', () => {
  const data = mk('tpl-data-');
  const key = relative(realpathSync(data), realpathSync(ROOT)).replaceAll('\\', '/');
  writeFileSync(join(data, 'templates.lock'), lockJson({ 'from-data-root': { version: '1.0.0', sha: SHA, source: 'registry', files: {} } }, key));
  const r = spawnSync('node', ['templates.mjs', 'list'], { cwd: ROOT, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: data } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /from-data-root/);
});

test('a corrupt templates.lock is reported and never overwritten', () => {
  const r = root();
  writeFileSync(join(r, 'templates.lock'), '{ "packs": { "keep": ');
  assert.throws(() => readLock(r), /templates\.lock/);
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /templates\.lock/);
  assert.throws(() => removePack(r, 'keep'), /templates\.lock/);
  assert.equal(readFileSync(join(r, 'templates.lock'), 'utf-8'), '{ "packs": { "keep": ');
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
});

test('a lock with the wrong shape is reported, an absent lock is empty', () => {
  const r = root();
  assert.deepEqual(readLock(r).packs, {});
  writeFileSync(join(r, 'templates.lock'), '[]');
  assert.throws(() => readLock(r), /templates\.lock/);
});

test('the lock is written through a temp file that is renamed into place', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  assert.deepEqual(readdirSync(r).filter((f) => f.endsWith('.tmp')), []);
  assert.ok(JSON.parse(readFileSync(join(r, 'templates.lock'), 'utf-8')).checkouts['.'].demo);
});

// Anything squatting on the temp lock path makes the lock write fail, which is
// the first change an install makes.
const squatTmpLock = (r) => mkdirSync(join(r, `templates.lock.${process.pid}.tmp`));

// Fails the copy of the second file, the late failure an install has to undo.
function withFailingCopy(fn) {
  const real = fs.copyFileSync;
  let copies = 0;
  fs.copyFileSync = (...a) => { if (++copies === 2) throw new Error('simulated copy failure'); return real(...a); };
  syncBuiltinESMExports();
  try { return fn(); } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
}

test('a failure during the copy removes the files it wrote and leaves nothing behind', () => {
  const r = root();
  assert.throws(() => withFailingCopy(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) })), /simulated copy failure/);
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
  assert.equal(existsSync(join(r, 'templates.lock')), false);
  assert.equal(installPack(r, { entry: reg(), clone: cloner(() => packDir()) }).id, 'demo');
});

// Runs an install in a child process that is killed at the copy of file `at`.
function killedInstall(r, { at, pack, version = '0.1.0', force = false }) {
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const real = fs.copyFileSync;
    let copies = 0;
    fs.copyFileSync = (...a) => { if (++copies === ${at}) { fs.writeSync(1, 'killed at copy ' + copies); process.kill(process.pid, 'SIGKILL'); } return real(...a); };
    syncBuiltinESMExports();
    const [, module, r, entry, pack] = process.argv;
    const { installPack } = await import(module);
    installPack(r, { entry: JSON.parse(entry), clone: () => pack, force: ${force} });
    fs.writeSync(1, ' and went on');`;
  const args = [pathToFileURL(join(ROOT, 'lib/templates-install.mjs')).href, r, JSON.stringify(reg({ version })), pack];
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script, ...args], { encoding: 'utf-8' });
  assert.equal(res.stdout, `killed at copy ${at}`, res.stderr);
}

test('a first install killed partway can be finished with add --force, or removed', () => {
  for (const at of [1, 2]) {
    const r = root();
    killedInstall(r, { at, pack: packDir() });
    assert.equal(installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true }).files.length, 2);
    assert.deepEqual(installedPacks(r)[0].modified, []);

    const other = root();
    killedInstall(other, { at, pack: packDir() });
    removePack(other, 'demo');
    assert.equal(existsSync(join(other, 'templates/demo')), false);
    assert.deepEqual(installedPacks(other), []);
  }
});

test('a forced replacement killed partway can be finished or removed, and keeps the user\'s own file', () => {
  // The new version renames one file, so its name is not in the old record.
  const v2 = () => packDir(
    manifest({ version: '0.2.0', templates: [{ ...manifest().templates[0], id: 'fresh', files: { cv: 'templates/cv-template.fresh.html', cover: 'templates/cover-letter-template.fresh.html' } }] }),
    { 'templates/cv-template.fresh.html': CV, 'templates/cover-letter-template.fresh.html': COVER },
  );
  for (const finish of [true, false]) {
    const r = root();
    installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
    const mine = join(r, 'templates/demo/notes.txt');
    writeFileSync(mine, 'mine');
    killedInstall(r, { at: 2, pack: v2(), version: '0.2.0', force: true });
    if (finish) {
      installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(v2), force: true });
      assert.deepEqual(readdirSync(join(r, 'templates/demo')).sort(), ['cover-letter-template.fresh.html', 'cv-template.fresh.html', 'notes.txt']);
      assert.deepEqual(installedPacks(r)[0].modified, []);
    } else {
      removePack(r, 'demo', { force: true });
      assert.deepEqual(readdirSync(join(r, 'templates/demo')), ['notes.txt']);
    }
    assert.equal(readFileSync(mine, 'utf-8'), 'mine');
  }
});

test('a file that turned up at a pack file name after a killed install is set aside, not deleted', async () => {
  const rel = 'templates/demo/cover-letter-template.plain.html';
  // A first install, and an upgrade that keeps its file names.
  for (const [command, force] of [['add', false], ['remove', false], ['add', true], ['remove', true]]) {
    const e = addEnv();
    if (force) installPack(e.r, { entry: reg(), clone: cloner(() => packDir()) });
    killedInstall(e.r, { at: 2, pack: packDir(), force });
    writeFileSync(join(e.r, rel), 'mine');
    writeFileSync(join(e.r, `${rel}.bak`), 'an older backup');
    assert.throws(() => removePack(e.r, 'demo'), /modified since install/);
    assert.equal(await runCommand(e.r, command, ['demo', '--force'], { clone: e.clone, log: e.log }), 0, e.out.join('\n'));
    assert.equal(readFileSync(join(e.r, `${rel}.bak`), 'utf-8'), 'an older backup');
    assert.equal(readFileSync(join(e.r, `${rel}.bak.1`), 'utf-8'), 'mine');
    assert.match(e.out.join('\n'), command === 'add' ? /plain\.html\.bak\.1$/ : /plain\.html\.bak\.1; move templates\/demo\/ aside before you add the pack again$/);
    if (command === 'add') assert.deepEqual(installedPacks(e.r)[0].modified, []);
    else {
      assert.deepEqual(installedPacks(e.r), []);
      renameSync(join(e.r, 'templates/demo'), join(e.r, 'templates/demo-aside'));
      assert.equal(await runCommand(e.r, 'add', ['demo'], { clone: e.clone, log: e.log }), 0, 'the hint works');
    }
  }
});

test('a replacement does not change the mode of a pack folder that already has the right one', (t) => {
  if (process.platform === 'win32') return t.skip('no POSIX modes on Windows');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  writeFileSync(join(r, 'templates/demo/notes.txt'), 'mine');
  const real = fs.chmodSync;
  // As for a group-writable folder that belongs to another user.
  fs.chmodSync = (p, ...rest) => { if (String(p) === join(r, 'templates/demo')) throw Object.assign(new Error('EPERM: chmod'), { code: 'EPERM' }); return real(p, ...rest); };
  syncBuiltinESMExports();
  try { installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true }); } finally { fs.chmodSync = real; syncBuiltinESMExports(); }
  assert.deepEqual(installedPacks(r)[0].modified, []);
});

test('a replaced pack folder keeps its permissions, whether the replacement works or fails', (t) => {
  if (process.platform === 'win32') return t.skip('no POSIX modes on Windows');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const dir = join(r, 'templates/demo');
  chmodSync(dir, 0o700);
  assert.throws(() => withFailingCopy(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true })), /simulated copy failure/);
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true });
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
});

test('a lock that cannot be written fails the install before it copies anything', () => {
  const r = root();
  squatTmpLock(r);
  // The write's own error surfaces, not the error from cleaning up after it.
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), { code: 'EEXIST' });
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
  assert.equal(existsSync(join(r, 'templates.lock')), false);
  // The retry is not blocked by a half install.
  rmSync(join(r, `templates.lock.${process.pid}.tmp`), { recursive: true });
  assert.equal(installPack(r, { entry: reg(), clone: cloner(() => packDir()) }).id, 'demo');
});

test('the temp lock path is never written through a symlink planted there', (t) => {
  const r = root();
  const outside = join(mk('tpl-out-'), 'victim.txt');
  writeFileSync(outside, 'keep');
  try { symlinkSync(outside, join(r, `templates.lock.${process.pid}.tmp`)); } catch (err) { if (skipNoSymlink(t, err)) return; }
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), { code: 'EEXIST' });
  assert.equal(readFileSync(outside, 'utf-8'), 'keep');
  assert.equal(lstatSync(join(r, `templates.lock.${process.pid}.tmp`)).isSymbolicLink(), true, 'what the write did not create, it does not remove');
  assert.equal(existsSync(join(r, 'templates', 'demo')), false);
});

test('a clone that cannot be cleaned up is a warning, and the install still reports success', (t) => {
  if (noChmod()) return t.skip('chmod 555 does not block removal here');
  const r = root();
  const parent = mk('tpl-parent-');
  const clone = cloner(() => {
    const dir = packDir();
    const inside = join(parent, 'clone');
    cpSync(dir, inside, { recursive: true });
    chmodSync(parent, 0o555);
    return inside;
  });
  const warned = [];
  const realError = console.error;
  console.error = (...a) => warned.push(a.join(' '));
  let res;
  try {
    res = installPack(r, { entry: reg(), clone });
  } finally {
    console.error = realError;
    chmodSync(parent, 0o755);
  }
  assert.equal(res.id, 'demo');
  assert.ok(readLock(r).packs.demo, 'the lock entry was written');
  assert.equal(warned.length, 1, warned.join('\n'));
  assert.match(warned[0], /could not remove the temporary clone/);
  // A retry is told it is installed, which is true.
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /already installed/);
});

test('a late failure during a forced reinstall restores the previous version', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const v2 = () => packDir(manifest({ version: '0.2.0' }), { 'templates/cv-template.plain.html': CV + '<!-- v2 -->' });
  assert.throws(() => withFailingCopy(() => installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(v2), force: true })), /simulated copy failure/);
  assert.equal(readFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'utf-8'), CV);
  assert.equal(existsSync(join(r, 'templates/demo/cover-letter-template.plain.html')), true);
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
});

test('one file that cannot be removed does not stop the rest, and the lock keeps only it', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const stuck = join(r, 'templates/demo/cv-template.plain.html');
  rmSync(stuck);
  mkdirSync(stuck);
  writeFileSync(join(stuck, 'inner'), 'x');
  assert.throws(() => removePack(r, 'demo', { force: true }), /could not remove[\s\S]*cv-template\.plain\.html/);
  assert.equal(existsSync(join(r, 'templates/demo/cover-letter-template.plain.html')), false);
  assert.deepEqual(Object.keys(readLock(r).packs.demo.files), ['templates/demo/cv-template.plain.html']);
});

// ---- review of #5953: lock records, concurrency, inspection errors, symlinks ----
const skipNoSymlink = (t, err) => {
  if (err?.code === 'EPERM' || err?.code === 'EACCES') { t.skip(`cannot create symlinks here: ${err.code}`); return true; }
  throw err;
};
const lockText = (r) => readFileSync(join(r, 'templates.lock'), 'utf-8');
const noChmod = () => process.platform === 'win32' || process.getuid?.() === 0;

test('a lock record without a valid files map is rejected, and remove leaves the files on disk', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const record = readLock(r).packs.demo;
  for (const files of [undefined, null, [], 'x', 7, { 'templates/demo/cv-template.plain.html': 7 }]) {
    writeFileSync(join(r, 'templates.lock'), lockJson({ demo: { ...record, files } }));
    const before = lockText(r);
    assert.throws(() => readLock(r), /templates\.lock[\s\S]*"demo"[\s\S]*files/, JSON.stringify(files));
    assert.throws(() => removePack(r, 'demo', { force: true }), /templates\.lock/, JSON.stringify(files));
    assert.equal(lockText(r), before, 'the lock is left as it was');
    assert.equal(existsSync(join(r, 'templates/demo/cv-template.plain.html')), true, 'the pack files stay');
  }
  for (const rec of [null, [], 'demo']) {
    writeFileSync(join(r, 'templates.lock'), lockJson({ demo: rec }));
    assert.throws(() => readLock(r), /"demo"/, JSON.stringify(rec));
  }
  // An explicitly empty map is a record of a pack with no files, not a malformed one.
  writeFileSync(join(r, 'templates.lock'), lockJson({ demo: { ...record, files: {} } }));
  assert.deepEqual(readLock(r).packs.demo.files, {});
});

test('install and remove refuse to run while another process holds the lock, and change nothing', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const before = lockText(r);
  // The lock directory beside templates.lock is the repo's own convention: <file>.lock.
  const held = tryAcquireDirLockSync(join(r, 'templates.lock.lock'), { staleMs: 60_000 });
  assert.ok(held, 'the test takes the lock');
  try {
    const other = () => packDir(manifest({ id: 'other', name: 'career-ops-template-other', templates: [{ ...manifest().templates[0], id: 'plain2', files: { cv: 'templates/cv-template.plain2.html', cover: 'templates/cover-letter-template.plain2.html' } }] }),
      { 'templates/cv-template.plain2.html': CV, 'templates/cover-letter-template.plain2.html': COVER });
    const otherEntry = reg({ id: 'other', name: 'career-ops-template-other', repo: 'https://github.com/someone/career-ops-template-other' });
    assert.throws(() => installPack(r, { entry: otherEntry, clone: cloner(other) }), /in use by another templates\.mjs command/);
    assert.throws(() => removePack(r, 'demo'), /in use by another templates\.mjs command/);
    assert.equal(existsSync(join(r, 'templates', 'other')), false);
    assert.equal(existsSync(join(r, 'templates/demo/cv-template.plain.html')), true);
    assert.equal(lockText(r), before);
  } finally {
    held.release();
  }
  assert.equal(removePack(r, 'demo').id, 'demo');
  assert.equal(existsSync(join(r, 'templates.lock.lock')), false, 'the lock is released after a remove');
});

test('the lock is released when an install fails', () => {
  const r = root();
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir(manifest(), { 'templates/cv-template.plain.html': 'no placeholders' })) }), /failed validation/);
  assert.equal(existsSync(join(r, 'templates.lock.lock')), false);
  mkdirSync(join(r, 'templates', 'demo'));
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /not installed by templates\.mjs/);
  assert.equal(existsSync(join(r, 'templates.lock.lock')), false);
  rmSync(join(r, 'templates', 'demo'), { recursive: true });
  assert.equal(installPack(r, { entry: reg(), clone: cloner(() => packDir()) }).id, 'demo');
  assert.equal(existsSync(join(r, 'templates.lock.lock')), false);
});

test('remove does not drop the lock entry of a file it could not inspect', (t) => {
  if (noChmod()) return t.skip('chmod 000 does not block reads here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const dir = join(r, 'templates/demo');
  // With search permission gone, lstat of a file inside fails with EACCES, not ENOENT:
  // the file is there, it just cannot be looked at.
  chmodSync(dir, 0o000);
  try {
    assert.throws(() => removePack(r, 'demo', { force: true }), /could not remove[\s\S]*cv-template\.plain\.html/);
    assert.deepEqual(Object.keys(readLock(r).packs.demo.files).sort(), ['templates/demo/cover-letter-template.plain.html', 'templates/demo/cv-template.plain.html']);
  } finally {
    chmodSync(dir, 0o755);
  }
  assert.equal(existsSync(join(dir, 'cv-template.plain.html')), true);
  assert.equal(removePack(r, 'demo', { force: true }).removed.length, 2);
});

test('a forced reinstall stops at a file it could not inspect, before reading any template', (t) => {
  if (noChmod()) return t.skip('chmod 000 does not block reads here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const dir = join(r, 'templates/demo');
  chmodSync(dir, 0o000);
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true }), /cv-template\.plain\.html could not be inspected \(EACCES/);
  } finally {
    chmodSync(dir, 0o755);
  }
  assert.deepEqual(installedPacks(r)[0].modified, []);
});

test('a fresh install refuses a symlinked templates/ and writes nothing through it', (t) => {
  const r = root(false);
  const outside = mk('tpl-out-');
  try { symlinkSync(outside, join(r, 'templates')); } catch (err) { if (skipNoSymlink(t, err)) return; }
  assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /symlink/);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(existsSync(join(r, 'templates.lock')), false);
});

for (const live of [false, true]) {
  test(`remove needs --force for a ${live ? 'live' : 'dangling'} symlink that replaced a pack file`, (t) => {
    const r = root();
    installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
    const locked = join(r, 'templates/demo/cv-template.plain.html');
    const target = join(mk('tpl-out-'), 'elsewhere.html');
    // A live link to identical content hashes the same as the pack file did,
    // so only the link itself can show the file was replaced.
    if (live) writeFileSync(target, CV);
    rmSync(locked);
    try { symlinkSync(target, locked); } catch (err) { if (skipNoSymlink(t, err)) return; }
    assert.throws(() => removePack(r, 'demo'), /modified[\s\S]*cv-template\.plain\.html/);
    assert.equal(lstatSync(locked).isSymbolicLink(), true, 'the link is still there');
    assert.ok(readLock(r).packs.demo);
    assert.equal(removePack(r, 'demo', { force: true }).id, 'demo');
    assert.throws(() => lstatSync(locked), { code: 'ENOENT' }, 'the link itself is gone');
    assert.equal(existsSync(target), live, 'only the link was removed, never its target');
  });
}

test('list flags a lock path outside the pack directory without reading it', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  writeFileSync(join(r, 'secret.txt'), 'private');
  const rel = 'templates/demo/../../secret.txt';
  const lock = readLock(r);
  lock.packs.demo.files[rel] = 'sha256-' + createHash('sha256').update('private').digest('hex');
  writeFileSync(join(r, 'templates.lock'), lockJson(lock.packs));
  // The hash matches what is at that path, so reading it would report it unchanged.
  const demo = installedPacks(r).find((p) => p.id === 'demo');
  assert.ok(demo.modified.includes(rel), JSON.stringify(demo.modified));
  assert.ok(!demo.modified.includes('templates/demo/cv-template.plain.html'), 'the pack\'s own files are still judged on their content');
});

test('list flags files reached through a symlinked pack directory without reading them', (t) => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const outside = mk('tpl-out-');
  writeFileSync(join(outside, 'cv-template.plain.html'), CV);
  writeFileSync(join(outside, 'cover-letter-template.plain.html'), COVER);
  rmSync(join(r, 'templates/demo'), { recursive: true });
  try { symlinkSync(outside, join(r, 'templates/demo')); } catch (err) { if (skipNoSymlink(t, err)) return; }
  assert.deepEqual(installedPacks(r).find((p) => p.id === 'demo').modified.sort(), ['templates/demo/cover-letter-template.plain.html', 'templates/demo/cv-template.plain.html']);
});

// ---- the add command, through the CLI's own wiring ----
function addEnv() {
  const r = root();
  mkdirSync(join(r, 'templates-registry'));
  writeFileSync(join(r, 'templates-registry', 'demo.json'), JSON.stringify(reg()));
  const calls = [];
  const clone = (url, sha) => { calls.push({ url, sha }); return packDir(); };
  const out = [];
  const log = { log: (m) => out.push(String(m)), error: (m) => out.push(String(m)) };
  return { r, calls, clone, out, log };
}

test('add <id> sends the registry entry URL and pinned SHA to the clone', async () => {
  const e = addEnv();
  const code = await runCommand(e.r, 'add', ['demo'], { clone: e.clone, log: e.log });
  assert.equal(code, 0, e.out.join('\n'));
  assert.deepEqual(e.calls, [{ url: URL_, sha: SHA }]);
  assert.ok(readLock(e.r).packs.demo);
});

test('add refuses --sha for a registered pack, and a --sha with no operand', async () => {
  const e = addEnv();
  assert.equal(await runCommand(e.r, 'add', ['demo', '--sha', SHA], { clone: e.clone, log: e.log }), 2);
  assert.equal(await runCommand(e.r, 'add', ['demo', '--sha'], { clone: e.clone, log: e.log }), 2);
  assert.equal(await runCommand(e.r, 'add', ['someone/career-ops-template-x', '--sha'], { clone: e.clone, log: e.log }), 2);
  assert.equal(await runCommand(e.r, 'add', ['demo', '--sha', 'zzz'], { clone: e.clone, log: e.log }), 2);
  assert.deepEqual(e.calls, []);
});

test('add rejects an unknown flag such as --sha=<commit>', async () => {
  // An unregistered owner/repo with --confirm: the only thing standing between
  // this and an install is the parser, so the exit code and message are its own.
  // (For the registered `demo`, a later check also returns 2 for any --sha.)
  const e = addEnv();
  assert.equal(await runCommand(e.r, 'add', ['someone/career-ops-template-demo2', `--sha=${SHA}`, '--confirm'], { clone: e.clone, log: e.log }), 2);
  assert.match(e.out.join('\n'), /unknown option --sha=/);
  assert.deepEqual(e.calls, []);
});

test('available skips a registry entry that is not valid, names its file, and lists the rest', async () => {
  const e = addEnv();
  writeFileSync(join(e.r, 'templates-registry', 'bad.json'), '{}');
  writeFileSync(join(e.r, 'templates-registry', 'worse.json'), JSON.stringify({ name: 'career-ops-template-worse', id: { toString: null } }));
  assert.equal(await runCommand(e.r, 'available', [], { clone: e.clone, log: e.log }), 0, e.out.join('\n'));
  const text = e.out.join('\n');
  assert.match(text, /^demo\s+v0\.1\.0/m);
  assert.match(text, /bad\.json[^\n]*skipped/);
  assert.match(text, /worse\.json[^\n]*skipped/);
  // An invalid entry is not installable either.
  assert.equal(await runCommand(e.r, 'add', ['bad'], { clone: e.clone, log: e.log }), 1);
  assert.deepEqual(e.calls, []);
});

test('add of an unregistered owner/repo needs --sha and --confirm', async () => {
  const e = addEnv();
  assert.equal(await runCommand(e.r, 'add', ['someone/career-ops-template-demo2', '--sha', SHA], { clone: e.clone, log: e.log }), 2);
  assert.deepEqual(e.calls, []);
});

// ---- second round of #5953 review: lock ids, special files, registry identity ----
test('a lock pack id that is not a valid pack id is rejected, and remove does not act on it', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const record = readLock(r).packs.demo;
  for (const id of ['..', '../x', 'a/b', 'Demo', '-x', '']) {
    writeFileSync(join(r, 'templates.lock'), lockJson({ [id]: record }));
    assert.throws(() => readLock(r), /templates\.lock[\s\S]*pack id/, JSON.stringify(id));
    assert.throws(() => installedPacks(r), /templates\.lock/, JSON.stringify(id));
  }
  assert.equal(existsSync(join(r, 'templates/demo/cv-template.plain.html')), true, 'the pack files stay');
});

test('a forced reinstall refuses a pack file replaced by a FIFO instead of blocking on it', (t) => {
  if (process.platform === 'win32') return t.skip('no FIFOs on Windows');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const f = join(r, 'templates/demo/cv-template.plain.html');
  rmSync(f);
  if (spawnSync('mkfifo', [f]).status !== 0) return t.skip('mkfifo is not available');
  const next = packDir(manifest({ version: '0.2.0' }));
  const script = `
    import { installPack } from ${JSON.stringify(new URL('../lib/templates-install.mjs', import.meta.url).href)};
    const [root, dir, entry] = process.argv.slice(1);
    try { installPack(root, { entry: JSON.parse(entry), clone: () => dir, force: true }); console.log('installed'); }
    catch (err) { console.log('refused: ' + err.message); }`;
  // A child with a timeout: a read of a FIFO with no writer blocks the whole
  // process, so nothing in this one could report it.
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script, r, next, JSON.stringify(reg({ version: '0.2.0' }))], { encoding: 'utf-8', timeout: 10_000 });
  assert.equal(res.error, undefined, `the install blocked: ${res.error}`);
  assert.match(res.stdout, /refused: .*cv-template\.plain\.html is not a regular file/);
  assert.equal(lstatSync(f).isFIFO(), true, 'the FIFO is left where it was');
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
});

test('a registry file whose name is not <id>.json is skipped, listed by file, and cannot be added', async () => {
  const e = addEnv();
  writeFileSync(join(e.r, 'templates-registry', 'wrong.json'), JSON.stringify(reg({ id: 'other', name: 'career-ops-template-other', repo: 'https://github.com/someone/career-ops-template-other' })));
  assert.equal(await runCommand(e.r, 'available', [], { clone: e.clone, log: e.log }), 0);
  const text = e.out.join('\n');
  assert.match(text, /wrong\.json[^\n]*skipped[^\n]*filename must equal/);
  assert.doesNotMatch(text, /^other\s/m);
  assert.equal(await runCommand(e.r, 'add', ['other'], { clone: e.clone, log: e.log }), 1);
  assert.deepEqual(e.calls, []);
});

test('add refuses a target that is one entry\'s name and another\'s id, and clones nothing', async () => {
  const e = addEnv();
  // Pack "x" has the name career-ops-template-x; pack "career-ops-template-x" has that string as its id.
  const x = reg({ id: 'x', name: 'career-ops-template-x', repo: 'https://github.com/someone/career-ops-template-x' });
  const y = reg({ id: 'career-ops-template-x', name: 'career-ops-template-career-ops-template-x', repo: 'https://github.com/someone/career-ops-template-career-ops-template-x' });
  writeFileSync(join(e.r, 'templates-registry', 'x.json'), JSON.stringify(x));
  writeFileSync(join(e.r, 'templates-registry', 'career-ops-template-x.json'), JSON.stringify(y));
  assert.equal(await runCommand(e.r, 'add', ['career-ops-template-x'], { clone: e.clone, log: e.log }), 1);
  assert.match(e.out.join('\n'), /matches more than one registry entry/);
  assert.deepEqual(e.calls, []);
});

// ---- a record belongs to the checkout that holds its files (#5953) ----
const CV_REL = 'templates/demo/cv-template.plain.html';
const install = (r, data, over = {}) => installPack(r, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data, ...over });
const listed = (r, data) => installedPacks(r, { lockRoot: data }).map((p) => [p.id, p.modified]);

test('a second checkout on the same data root neither sees nor removes the first one\'s pack', () => {
  const [a, b, data] = [root(), root(), mk('tpl-data-')];
  install(a, data);
  const before = readFileSync(join(data, 'templates.lock'), 'utf-8');
  assert.deepEqual(listed(b, data), []);
  for (const force of [false, true]) {
    assert.throws(() => removePack(b, 'demo', { lockRoot: data, force }), /"demo" is not installed in this checkout[\s\S]*tpl-root-/);
  }
  assert.equal(readFileSync(join(data, 'templates.lock'), 'utf-8'), before);
  assert.equal(existsSync(join(a, CV_REL)), true);
  assert.deepEqual(listed(a, data), [['demo', []]]);
});

test('each checkout installs, replaces and removes its own copy of a pack', () => {
  const [a, b, data] = [root(), root(), mk('tpl-data-')];
  install(a, data);
  install(b, data);
  install(b, data, { force: true, entry: reg({ version: '0.2.0' }), clone: cloner(() => packDir(manifest({ version: '0.2.0' }))) });
  assert.equal(readLock(data, a).packs.demo.version, '0.1.0');
  assert.equal(readLock(data, b).packs.demo.version, '0.2.0');
  removePack(b, 'demo', { lockRoot: data });
  assert.equal(existsSync(join(b, CV_REL)), false);
  assert.equal(existsSync(join(a, CV_REL)), true);
  assert.deepEqual(listed(a, data), [['demo', []]]);
  removePack(a, 'demo', { lockRoot: data });
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'templates.lock'), 'utf-8')).checkouts, {});
});

test('a checkout that is its own data root keeps its packs when the folder moves', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const moved = join(mk('tpl-moved-'), 'career-ops');
  renameSync(r, moved);
  assert.deepEqual(installedPacks(moved).map((p) => [p.id, p.modified]), [['demo', []]]);
});

test('a symlinked spelling of the checkout or the data root names the same record', { skip: process.platform === 'win32' }, () => {
  const [r, data, links] = [root(), mk('tpl-data-'), mk('tpl-links-')];
  symlinkSync(r, join(links, 'code'), 'dir');
  symlinkSync(data, join(links, 'data'), 'dir');
  install(join(links, 'code'), join(links, 'data'));
  assert.deepEqual(listed(r, data), [['demo', []]]);
});

test('a lock with a malformed checkout entry is rejected', () => {
  const r = root();
  for (const body of [{ packs: {} }, { checkouts: [] }, { checkouts: { '.': null } }, { checkouts: { '../other': [] } }]) {
    writeFileSync(join(r, 'templates.lock'), JSON.stringify({ lockfileVersion: 1, ...body }));
    assert.throws(() => readLock(r), /templates\.lock/, JSON.stringify(body));
  }
});

// ---- third round of #5953 review ----
test('install refuses a Claude Code plugin copy, before cloning', () => {
  const config = mk('tpl-claude-');
  const copy = join(config, 'plugins', 'cache', 'market', 'career-ops');
  mkdirSync(join(copy, 'templates'), { recursive: true });
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    const clone = cloner(() => packDir());
    assert.throws(() => installPack(copy, { entry: reg(), clone, lockRoot: root() }), /Claude Code plugin/);
    assert.deepEqual(clone.calls, []);
    assert.equal(existsSync(join(copy, 'templates', 'demo')), false);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('a command from another data root is refused while one is changing this checkout', () => {
  const r = root();
  const dataA = root(false);
  const dataB = root(false);
  installPack(r, { entry: reg(), clone: cloner(() => packDir()), lockRoot: dataA });
  const held = tryAcquireDirLockSync(join(realpathSync(r), 'templates.lock.lock'), { staleMs: 60_000 });
  assert.ok(held, 'the test takes the checkout lock');
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), lockRoot: dataB }), /in use by another templates\.mjs command/);
    assert.throws(() => removePack(r, 'demo', { lockRoot: dataA }), /in use by another templates\.mjs command/);
    assert.equal(existsSync(join(r, 'templates/demo/cv-template.plain.html')), true);
  } finally {
    held.release();
  }
  assert.equal(removePack(r, 'demo', { lockRoot: dataA }).id, 'demo');
  for (const dir of [r, dataA, dataB]) assert.equal(existsSync(join(dir, 'templates.lock.lock')), false, dir);
});

test('a failed forced reinstall restores the file mode as well as the contents', (t) => {
  if (process.platform === 'win32') return t.skip('no POSIX modes on Windows');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const file = join(r, 'templates/demo/cv-template.plain.html');
  chmodSync(file, 0o600);
  assert.throws(() => withFailingCopy(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true })), /simulated copy failure/);
  assert.equal(readFileSync(file, 'utf-8'), CV);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
});

test('add refuses a second --sha instead of letting it replace the first', async () => {
  const e = addEnv();
  const args = ['someone/career-ops-template-demo', '--sha', SHA, '--sha', 'c'.repeat(40), '--confirm'];
  assert.equal(await runCommand(e.r, 'add', args, { clone: e.clone, log: e.log }), 2);
  assert.match(e.out.join('\n'), /--sha was given twice/);
  assert.deepEqual(e.calls, []);
});

test('add of an unregistered pack with --sha and --confirm installs it as unverified', async () => {
  const e = addEnv();
  const pin = 'c'.repeat(40);
  assert.equal(await runCommand(e.r, 'add', ['someone/career-ops-template-demo', '--sha', pin, '--confirm'], { clone: e.clone, log: e.log }), 0, e.out.join('\n'));
  assert.deepEqual(e.calls, [{ url: URL_, sha: pin }]);
  assert.equal(readLock(e.r).packs.demo.source, 'unverified');
});

test('a backup takes the pack files templates.lock records, not only the lock', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const warnings = [];
  const failed = [];
  const paths = backupPaths(r, warnings, failed);
  for (const f of ['templates/demo/cv-template.plain.html', 'templates/demo/cover-letter-template.plain.html']) assert.ok(paths.includes(f), f);
  assert.deepEqual([warnings, failed], [[], []]);
});

test('a backup says so when pack files live in a checkout outside the data root', () => {
  const checkout = root();
  const data = root(false);
  installPack(checkout, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data });
  const warnings = [];
  const paths = backupPaths(data, warnings, []);
  assert.deepEqual(paths.filter((p) => p.includes('demo')), []);
  assert.equal(warnings.length, 1, JSON.stringify(warnings));
  assert.match(warnings[0], /template packs[\s\S]*outside the data root/);
});

test('a backup fails on a templates.lock it cannot read, and never follows a lock path out of the pack', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const record = readLock(r).packs.demo;
  writeFileSync(join(r, 'templates.lock'), lockJson({ demo: { ...record, files: { 'templates/demo/../../secret.txt': 'sha256-x' } } }));
  writeFileSync(join(r, 'secret.txt'), 'private');
  let failed = [];
  assert.ok(!backupPaths(r, [], failed).some((p) => p.includes('secret')));
  assert.match(JSON.stringify(failed), /outside templates\/demo/);
  writeFileSync(join(r, 'templates.lock'), '{');
  failed = [];
  backupPaths(r, [], failed);
  assert.match(JSON.stringify(failed), /not valid JSON/);
});

test('a backup fails when templates.lock changes while it runs, instead of reporting success', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const dest = mk('tpl-bk-');
  const record = readLock(r).packs.demo;
  // A forced reinstall lands after the files were listed: swap the lock when the first pack file is copied.
  const real = fs.copyFileSync;
  let swapped = false;
  fs.copyFileSync = (src, ...rest) => {
    if (!swapped && String(src).includes(join('templates', 'demo'))) {
      swapped = true;
      writeFileSync(join(r, 'templates.lock'), lockJson({ demo: { ...record, version: '0.2.0' } }));
    }
    return real(src, ...rest);
  };
  syncBuiltinESMExports();
  let result;
  try {
    result = runBackup({ dataRoot: r, dest });
  } finally {
    fs.copyFileSync = real;
    syncBuiltinESMExports();
  }
  assert.ok(swapped, 'the lock was swapped during the run');
  assert.match(JSON.stringify(result.failed), /templates\.lock[\s\S]*changed while the backup ran/);
});

// A reinstall deletes the old pack files before it writes the new lock, so a
// backup that only compares lock bytes can copy the old lock beside missing files.
test('a backup does not run while an install holds templates.lock, and copies nothing', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const dest = mk('tpl-bk-');
  const held = tryAcquireDirLockSync(join(realpathSync(r), 'templates.lock.lock'), { staleMs: 60_000 });
  assert.ok(held, 'the test took the install lock');
  let result;
  try { result = runBackup({ dataRoot: r, dest }); } finally { held.release(); }
  assert.match(JSON.stringify(result.failed), /templates\.lock[\s\S]*in use by another templates\.mjs command[\s\S]*nothing was copied/);
  assert.equal(result.copied, 0);
  assert.deepEqual(readdirSync(dest), [], 'no lock and no pack file reached the destination');
});

// With no templates.lock the backup takes no lock. A first install can then
// create the file right after that check, so its appearance must fail the run.
test('a backup fails when the first templates.lock appears right after it decided not to lock', () => {
  const r = root(false);
  writeFileSync(join(r, 'cv.md'), '# cv\n');
  const lockFile = join(r, 'templates.lock');
  const real = fs.readFileSync;
  let appeared = false;
  fs.readFileSync = (file, ...rest) => {
    if (appeared || String(file) !== lockFile) return real(file, ...rest);
    appeared = true;
    try { return real(file, ...rest); } finally { writeFileSync(lockFile, lockJson({})); }
  };
  syncBuiltinESMExports();
  let result;
  try {
    result = runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  } finally {
    fs.readFileSync = real;
    syncBuiltinESMExports();
  }
  assert.ok(appeared, 'the lock was created during the run');
  assert.match(JSON.stringify(result.failed), /templates\.lock[\s\S]*changed while the backup ran/);
});

test('a backup of a read-only data root with no templates.lock still copies', (t) => {
  if (noChmod()) return t.skip('chmod does not stop writes here');
  const r = root(false);
  writeFileSync(join(r, 'cv.md'), '# cv\n');
  const dest = mk('tpl-bk-');
  chmodSync(r, 0o555);
  let result;
  try { result = runBackup({ dataRoot: r, dest }); } finally { chmodSync(r, 0o755); }
  assert.deepEqual(result.failed, []);
  assert.equal(result.copied, 1);
});

test('a backup does not run during a first install, which has no pack to copy yet', () => {
  const r = root();
  const real = fs.copyFileSync;
  let during = null;
  fs.copyFileSync = (...a) => {
    if (!during) { fs.copyFileSync = real; syncBuiltinESMExports(); during = runBackup({ dataRoot: r, dest: mk('tpl-bk-') }); }
    return real(...a);
  };
  syncBuiltinESMExports();
  try { installPack(r, { entry: reg(), clone: cloner(() => packDir()) }); } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
  assert.match(JSON.stringify(during?.failed), /in use by another templates\.mjs command[\s\S]*nothing was copied/);
});

// The backup starts first and sees no templates.lock; the install then writes its
// record and one file, the backup copies both, and the install fails and undoes
// everything. The run began and ended with no lock, but copied half a pack.
test('a backup fails when a first install comes and goes while it runs', () => {
  const r = root();
  writeFileSync(join(r, 'cv.md'), '# cv\n');
  const lockFile = join(r, 'templates.lock');
  const record = join(r, 'templates/demo/cv-template.plain.html');
  const dest = mk('tpl-bk-');
  const real = { read: fs.readFileSync, rename: fs.renameSync };
  let started = false;
  fs.readFileSync = (file, ...rest) => {
    if (started || String(file) !== lockFile) return real.read(file, ...rest);
    started = true;
    try { return real.read(file, ...rest); } finally {
      const files = { 'templates/demo/cv-template.plain.html': 'sha256-x', 'templates/demo/cover-letter-template.plain.html': 'sha256-y' };
      writeFileSync(lockFile, lockJson({ demo: { files, pending: true } }));
      mkdirSync(dirname(record));
      writeFileSync(record, CV);
    }
  };
  fs.renameSync = (from, to) => {
    real.rename(from, to);
    if (!String(to).endsWith(basename(record))) return;
    rmSync(dirname(record), { recursive: true });
    rmSync(lockFile);
  };
  syncBuiltinESMExports();
  let result;
  try { result = runBackup({ dataRoot: r, dest }); } finally {
    fs.readFileSync = real.read;
    fs.renameSync = real.rename;
    syncBuiltinESMExports();
  }
  assert.ok(existsSync(join(dest, 'templates/demo/cv-template.plain.html')) && !existsSync(lockFile), 'half a pack was copied and the install was undone');
  assert.match(JSON.stringify(result.failed), /templates\.lock changed while the backup ran/);
});

test('a symlinked templates/ in a checkout outside the data root is a warning, and inside it a failure', (t) => {
  for (const inside of [false, true]) {
    const data = root(false);
    const checkout = inside ? join(data, 'checkout') : root();
    mkdirSync(join(checkout, 'templates'), { recursive: true });
    installPack(checkout, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data });
    renameSync(join(checkout, 'templates'), join(checkout, 'moved'));
    try { symlinkSync('moved', join(checkout, 'templates'), 'dir'); } catch (err) { if (skipNoSymlink(t, err)) return; }
    const result = runBackup({ dataRoot: data, dest: mk('tpl-bk-') });
    assert.equal(result.failed.length, inside ? 2 : 0, JSON.stringify(result.failed));
    assert.equal(result.warnings.filter((w) => /outside the data root/.test(w)).length, inside ? 0 : 1);
  }
});

// A linked lock would move when it is rewritten, and two checkouts could share one
// without knowing, so nothing is written through or over a link.
test('add and remove refuse a symlinked templates.lock and change nothing', (t) => {
  for (const where of ['data root', 'separate checkout']) {
    for (const dangling of [false, true]) {
      const r = root();
      const data = where === 'data root' ? r : root(false);
      const opts = { lockRoot: data };
      installPack(r, { entry: reg(), clone: cloner(() => packDir()), ...opts });
      const store = join(mk('tpl-store-'), 'packs.json');
      const link = join(r, 'templates.lock');
      if (where === 'data root') renameSync(link, store); else writeFileSync(store, lockJson({}));
      try { symlinkSync(store, link); } catch (err) { if (skipNoSymlink(t, err)) return; }
      if (dangling) rmSync(store);
      const before = dangling ? null : readFileSync(store, 'utf-8');
      const add = (force) => () => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force, ...opts });
      for (const command of [add(false), add(true), () => removePack(r, 'demo', opts), () => removePack(r, 'demo', { force: true, ...opts })]) {
        assert.throws(command, /templates\.lock is a symlink[\s\S]*Put the file itself there/);
      }
      assert.ok(lstatSync(link).isSymbolicLink());
      assert.equal(existsSync(store) ? readFileSync(store, 'utf-8') : null, before);
      assert.equal(readFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'utf-8'), CV);
      assert.deepEqual(readdirSync(r).filter((name) => name.startsWith('templates.lock')), ['templates.lock'], 'no lock or temp file is left');
    }
  }
});

test('add and remove work in a data root and a checkout that are reached through a symlink', { skip: process.platform === 'win32' }, () => {
  const [r, data, links] = [root(), mk('tpl-data-'), mk('tpl-links-')];
  symlinkSync(r, join(links, 'code'), 'dir');
  symlinkSync(data, join(links, 'data'), 'dir');
  const opts = { lockRoot: join(links, 'data') };
  installPack(join(links, 'code'), { entry: reg(), clone: cloner(() => packDir()), ...opts });
  assert.deepEqual(Object.keys(readLock(data, r).packs), ['demo']);
  removePack(join(links, 'code'), 'demo', opts);
  assert.deepEqual(readLock(data, r).packs, {});
});

test('list reads a symlinked templates.lock, and fails on one that leads nowhere', (t) => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const store = join(mk('tpl-store-'), 'packs.json');
  renameSync(join(r, 'templates.lock'), store);
  try { symlinkSync(store, join(r, 'templates.lock')); } catch (err) { if (skipNoSymlink(t, err)) return; }
  assert.deepEqual(installedPacks(r).map((p) => p.id), ['demo']);
  rmSync(store);
  assert.throws(() => installedPacks(r), /templates\.lock is unreadable/);
});

test('a backup fails when templates.lock is a symlink, and still copies the rest', (t) => {
  for (const dangling of [false, true]) {
    const r = root();
    writeFileSync(join(r, 'cv.md'), '# cv\n');
    installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
    const store = join(mk('tpl-store-'), 'packs.json');
    renameSync(join(r, 'templates.lock'), store);
    try { symlinkSync(store, join(r, 'templates.lock')); } catch (err) { if (skipNoSymlink(t, err)) return; }
    if (dangling) rmSync(store);
    const dest = mk('tpl-bk-');
    const result = runBackup({ dataRoot: r, dest });
    assert.match(JSON.stringify(result.failed), /templates\.lock is a symlink, so it was not copied/);
    assert.equal(existsSync(join(dest, 'cv.md')), true);
    assert.equal(existsSync(join(dest, 'templates.lock')), false);
  }
});

test('rewriting templates.lock keeps its permissions, from the first byte', (t) => {
  if (noChmod()) return t.skip('modes are not enforced here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const lockFile = join(r, 'templates.lock');
  chmodSync(lockFile, 0o600);
  const real = fs.writeFileSync;
  const seen = [];
  fs.writeFileSync = (file, ...rest) => {
    if (typeof file === 'number') seen.push(fs.fstatSync(file).mode & 0o777);
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true });
    assert.equal(lstatSync(lockFile).mode & 0o777, 0o600);
    removePack(r, 'demo');
  } finally { fs.writeFileSync = real; syncBuiltinESMExports(); }
  assert.equal(lstatSync(lockFile).mode & 0o777, 0o600);
  assert.deepEqual(seen, [0o600, 0o600, 0o600]);
});

test('a failed replacement never leaves a private template readable while it is put back', (t) => {
  if (noChmod()) return t.skip('modes are not enforced here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const file = join(r, 'templates/demo/cv-template.plain.html');
  chmodSync(file, 0o600);
  const real = { copy: fs.copyFileSync, write: fs.writeFileSync };
  const seen = [];
  fs.copyFileSync = () => { throw new Error('disk full'); };
  fs.writeFileSync = (target, ...rest) => {
    real.write(target, ...rest);
    if (String(target) === file) seen.push(lstatSync(file).mode & 0o777);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true }), /disk full/);
  } finally { fs.copyFileSync = real.copy; fs.writeFileSync = real.write; syncBuiltinESMExports(); }
  assert.deepEqual(seen, [0o600]);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
});

// The folder loses its write permission during the copy, so the undo cannot delete
// the new file and writes the old, private contents over it.
test('a private template is not readable while it is put back over a copied file', (t) => {
  if (noChmod()) return t.skip('modes are not enforced here');
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const file = join(r, 'templates/demo/cv-template.plain.html');
  writeFileSync(file, 'my private edit');
  chmodSync(file, 0o600);
  const real = { copy: fs.copyFileSync, write: fs.writeFileSync };
  const seen = [];
  fs.copyFileSync = (from, to, ...rest) => {
    if (String(to) !== file) { chmodSync(dirname(file), 0o555); throw new Error('disk full'); }
    return real.copy(from, to, ...rest);
  };
  fs.writeFileSync = (target, ...rest) => {
    if (String(target) !== file) return real.write(target, ...rest);
    assert.ok(existsSync(file), 'the copied file was still there');
    real.write(target, ...rest);
    seen.push(lstatSync(file).mode & 0o777);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true }), /disk full/);
  } finally {
    fs.copyFileSync = real.copy;
    fs.writeFileSync = real.write;
    syncBuiltinESMExports();
    chmodSync(dirname(file), 0o755);
  }
  assert.deepEqual(seen, [0o600]);
  assert.equal(readFileSync(file, 'utf-8'), 'my private edit');
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
});

test('a backup does not copy a folder that took the place of a recorded pack file', () => {
  const r = root();
  writeFileSync(join(r, 'cv.md'), '# cv\n');
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const file = join(r, 'templates/demo/cv-template.plain.html');
  rmSync(file);
  mkdirSync(file);
  writeFileSync(join(file, 'notes.txt'), 'private');
  const dest = mk('tpl-bk-');
  const result = runBackup({ dataRoot: r, dest });
  assert.equal(existsSync(join(dest, 'templates/demo/cv-template.plain.html')), false);
  assert.deepEqual(result.failed.map((f) => f.path), ['templates/demo/cv-template.plain.html']);
  assert.match(result.failed[0].error, /not a regular file/);
  for (const copied of ['cv.md', 'templates.lock', 'templates/demo/cover-letter-template.plain.html']) assert.ok(existsSync(join(dest, copied)), copied);
});

test('a pack folder that cannot be read is a failure in the backup, not a crash, and one outside the data root a warning', (t) => {
  if (noChmod()) return t.skip('modes are not enforced here');
  for (const inside of [true, false]) {
    const checkout = root();
    const data = inside ? checkout : root(false);
    writeFileSync(join(data, 'cv.md'), '# cv\n');
    installPack(checkout, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data });
    const dest = mk('tpl-bk-');
    chmodSync(join(checkout, 'templates/demo'), 0o000);
    let result;
    try { result = runBackup({ dataRoot: data, dest }); } finally { chmodSync(join(checkout, 'templates/demo'), 0o755); }
    assert.ok(existsSync(join(dest, 'cv.md')));
    assert.equal(result.failed.some((f) => f.path.startsWith('templates/demo')), inside, JSON.stringify(result.failed));
    assert.equal(result.warnings.some((w) => /outside the data root/.test(w)), !inside);
  }
});

test('a checkout outside the data root that cannot be written does not stop the backup', (t) => {
  if (noChmod()) return t.skip('chmod does not stop writes here');
  const checkout = root();
  const data = root(false);
  installPack(checkout, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data });
  writeFileSync(join(data, 'cv.md'), '# cv\n');
  chmodSync(checkout, 0o555);
  let result;
  try { result = runBackup({ dataRoot: data, dest: mk('tpl-bk-') }); } finally { chmodSync(checkout, 0o755); }
  assert.deepEqual(result.failed, []);
  assert.equal(result.copied, 2);
});

test('a folder that cannot hold the lock is named, not reported as busy', (t) => {
  if (noChmod()) return t.skip('chmod does not stop writes here');
  const r = root();
  chmodSync(r, 0o555);
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /cannot lock templates\.lock: EACCES/);
  } finally { chmodSync(r, 0o755); }
});

test('a backup is also refused while a command is changing a checkout inside the data root', () => {
  const data = root(false);
  const checkout = join(data, 'checkout');
  mkdirSync(join(checkout, 'templates'), { recursive: true });
  installPack(checkout, { entry: reg(), clone: cloner(() => packDir()), lockRoot: data });
  const dest = mk('tpl-bk-');
  const held = tryAcquireDirLockSync(join(realpathSync(checkout), 'templates.lock.lock'), { staleMs: 60_000 });
  assert.ok(held, 'the test took the checkout lock');
  let result;
  try { result = runBackup({ dataRoot: data, dest }); } finally { held.release(); }
  assert.match(JSON.stringify(result.failed), /in use by another templates\.mjs command, a backup, an update or a rollback; try again in a moment/);
  assert.deepEqual(readdirSync(dest), []);
});

test('a backup frees the install locks when it finishes, and when it is refused', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const lockDir = join(realpathSync(r), 'templates.lock.lock');
  assert.deepEqual(runBackup({ dataRoot: r, dest: mk('tpl-bk-') }).failed, []);
  const after = tryAcquireDirLockSync(lockDir, { staleMs: 60_000 });
  assert.ok(after, 'an install can take the lock after a backup');
  after.release();
  const held = tryAcquireDirLockSync(lockDir, { staleMs: 60_000 });
  runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  held.release();
  const again = tryAcquireDirLockSync(lockDir, { staleMs: 60_000 });
  assert.ok(again, 'the install lock was left alone by a refused backup and is free once its owner lets go');
  again.release();
});

test('a dry run takes no install lock and runs while one is held', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const held = tryAcquireDirLockSync(join(realpathSync(r), 'templates.lock.lock'), { staleMs: 60_000 });
  let result;
  try { result = runBackup({ dataRoot: r, dest: mk('tpl-bk-'), dryRun: true }); } finally { held.release(); }
  assert.deepEqual(result.failed, []);
});

test('a backup of a data root with no templates.lock leaves no lock folder behind', () => {
  const r = root(false);
  writeFileSync(join(r, 'cv.md'), '# cv\n');
  assert.deepEqual(runBackup({ dataRoot: r, dest: mk('tpl-bk-') }).failed, []);
  assert.equal(existsSync(join(r, 'templates.lock.lock')), false);
});

test('a backup of an unchanged templates.lock reports no failure', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const result = runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  assert.deepEqual(result.failed, []);
});

test('git ignores installed pack folders and none of the shipped template folders', (t) => {
  const tracked = spawnSync('git', ['ls-files', 'templates'], { cwd: ROOT, encoding: 'utf-8' });
  if (tracked.status !== 0 || !tracked.stdout) return t.skip('not a git checkout');
  // The reviewed .gitignore in a scratch repository: no developer excludesFile,
  // global or system config, and no .git/info/exclude of this checkout.
  const repo = mk('tpl-ignore-');
  const env = { ...process.env, HOME: repo, XDG_CONFIG_HOME: repo, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, env }).status, 0);
  cpSync(join(ROOT, '.gitignore'), join(repo, '.gitignore'));
  const ignored = (p) => spawnSync('git', ['check-ignore', '--no-index', '-q', p], { cwd: repo, env }).status === 0;
  assert.equal(ignored('templates/demo/cv-template.plain.html'), true);
  const shipped = tracked.stdout.split('\n').filter((f) => f.split('/').length > 2);
  assert.ok(shipped.length > 0);
  assert.deepEqual(shipped.filter(ignored), []);
  assert.equal(ignored('templates/sections/new-section.html'), false);
});

test('list and available show the whole pinned SHA', async () => {
  const e = addEnv();
  assert.equal(await runCommand(e.r, 'add', ['demo'], { clone: e.clone, log: e.log }), 0);
  e.out.length = 0;
  await runCommand(e.r, 'list', [], { log: e.log });
  await runCommand(e.r, 'available', [], { log: e.log });
  assert.equal(e.out.filter((line) => line.includes(SHA)).length, 2, e.out.join('\n'));
});

// Runs `during(n, to)` before copy number n; a throw from it is that copy's failure.
function replaceWhile(r, during) {
  const real = fs.copyFileSync;
  let copies = 0;
  fs.copyFileSync = (from, to, ...rest) => { during(++copies, String(to)); return real(from, to, ...rest); };
  syncBuiltinESMExports();
  const v2 = () => packDir(manifest({ version: '0.2.0' }), { 'templates/cv-template.plain.html': CV + '<!-- v2 -->' });
  try { installPack(r, { entry: reg({ version: '0.2.0' }), clone: cloner(v2), force: true }); } catch (err) { return err; } finally {
    fs.copyFileSync = real;
    syncBuiltinESMExports();
  }
  return assert.fail('the replacement should have failed');
}

test('a template saved while a failing replacement runs is kept, and the old version goes back', () => {
  const rel = 'templates/demo/cv-template.plain.html';
  // Saved before the new copy lands, and saved over the new copy.
  for (const at of [1, 2]) {
    const r = root();
    installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
    const err = replaceWhile(r, (n) => {
      if (n === at) writeFileSync(join(r, rel), 'my new edit');
      if (n === 2) throw new Error('disk full');
    });
    assert.equal(readFileSync(join(r, `${rel}.bak`), 'utf-8'), 'my new edit', `saved before copy ${at}`);
    assert.equal(readFileSync(join(r, rel), 'utf-8'), CV);
    assert.match(err.message, /kept a file that may be yours as templates\/demo\/cv-template\.plain\.html\.bak/);
    assert.equal(readLock(r).packs.demo.version, '0.1.0');
    assert.deepEqual(installedPacks(r)[0].modified, []);
  }
});

test('a failed replacement does not write through a symlink that appeared at a template path', (t) => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const file = join(r, 'templates/demo/cv-template.plain.html');
  const mine = join(mk('tpl-mine-'), 'mine.html');
  writeFileSync(mine, 'mine');
  let skipped = null;
  replaceWhile(r, () => {
    try { symlinkSync(mine, file); } catch (err) { skipped = err; }
    throw new Error('disk full');
  });
  if (skipped) return skipNoSymlink(t, skipped);
  assert.equal(readFileSync(mine, 'utf-8'), 'mine');
  assert.equal(readFileSync(file, 'utf-8'), CV);
  assert.equal(lstatSync(`${file}.bak`).isSymbolicLink(), true);
});

test('half a copy left by a failed replacement is replaced, not kept as the user\'s', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  replaceWhile(r, (n, to) => { writeFileSync(to, CV.slice(0, 20)); throw new Error('disk full'); });
  assert.deepEqual(readdirSync(join(r, 'templates/demo')).sort(), ['cover-letter-template.plain.html', 'cv-template.plain.html']);
  assert.equal(readFileSync(join(r, 'templates/demo/cv-template.plain.html'), 'utf-8'), CV);
});

test('a backup says when a pack was only partly installed', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  assert.deepEqual(runBackup({ dataRoot: r, dest: mk('tpl-bk-') }).warnings, []);
  const lock = JSON.parse(readFileSync(join(r, 'templates.lock'), 'utf-8'));
  lock.checkouts['.'].demo.pending = true;
  writeFileSync(join(r, 'templates.lock'), JSON.stringify(lock));
  const result = runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /template pack "demo" was not completely installed/);
  assert.deepEqual(result.failed, []);
});

test('an empty or shortened template saved while a failing replacement runs is kept too', () => {
  const rel = 'templates/demo/cv-template.plain.html';
  for (const mine of ['', CV.slice(0, 20)]) {
    for (const at of [1, 2]) {
      const r = root();
      installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
      // Before copy 1 the file is in the way of the copy; before copy 2 it replaces the copy.
      replaceWhile(r, (n) => {
        if (n === at) writeFileSync(join(r, rel), mine);
        if (n === 2) throw new Error('disk full');
      });
      assert.equal(readFileSync(join(r, `${rel}.bak`), 'utf-8'), mine, `${mine.length} characters, before copy ${at}`);
      assert.equal(readFileSync(join(r, rel), 'utf-8'), CV);
    }
  }
});

test('a copied file the undo cannot read stays recorded, so add --force can finish', (t) => {
  if (noChmod()) return t.skip('modes are not enforced here');
  const r = root();
  const file = join(r, 'templates/demo/cv-template.plain.html');
  const real = fs.copyFileSync;
  let copies = 0;
  fs.copyFileSync = (...a) => { if (++copies === 2) { chmodSync(file, 0o000); throw new Error('disk full'); } return real(...a); };
  syncBuiltinESMExports();
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /disk full\nrollback incomplete:[\s\S]*cv-template\.plain\.html/);
  } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
  chmodSync(file, 0o644);
  installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true });
  assert.deepEqual(installedPacks(r)[0].modified, []);
});

test('a backup says which set-aside pack files it does not copy', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const aside = ['cv-template.plain.html.bak', 'cv-template.plain.html.bak.1'];
  for (const name of [...aside, 'notes.bak']) writeFileSync(join(r, 'templates/demo', name), 'mine');
  const { warnings, failed } = runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  assert.deepEqual(failed, []);
  assert.deepEqual(warnings.map((w) => w.split(' ')[0]).sort(), aside.map((name) => `templates/demo/${name}`));
  assert.match(warnings[0], /is not copied/);
});

test('a failed first install that leaves half a copy does not block the next add', () => {
  const r = root();
  const real = fs.copyFileSync;
  fs.copyFileSync = (from, to) => { writeFileSync(to, CV.slice(0, 20)); throw new Error('disk full'); };
  syncBuiltinESMExports();
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /disk full/);
  } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
  assert.equal(existsSync(join(r, 'templates/demo')), false);
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  assert.deepEqual(installedPacks(r)[0].modified, []);
});

test('an edit made while a first install fails stays recorded, backed up and out of the way of add --force', () => {
  const r = root();
  const rel = 'templates/demo/cv-template.plain.html';
  const real = fs.copyFileSync;
  let copies = 0;
  fs.copyFileSync = (...a) => { if (++copies === 2) { writeFileSync(join(r, rel), 'my edit'); throw new Error('disk full'); } return real(...a); };
  syncBuiltinESMExports();
  try {
    assert.throws(() => installPack(r, { entry: reg(), clone: cloner(() => packDir()) }), /disk full[\s\S]*cv-template\.plain\.html[\s\S]*--force/);
  } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
  assert.equal(readFileSync(join(r, rel), 'utf-8'), 'my edit');
  const dest = mk('tpl-bk-');
  runBackup({ dataRoot: r, dest });
  assert.equal(readFileSync(join(dest, rel), 'utf-8'), 'my edit');
  const { kept } = installPack(r, { entry: reg(), clone: cloner(() => packDir()), force: true });
  assert.deepEqual(kept, [`${rel}.bak`]);
  assert.equal(readFileSync(join(r, `${rel}.bak`), 'utf-8'), 'my edit');
});

test('an edit to a file only the failed new version has does not block the next replacement', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  const added = 'templates/demo/cv-template.extra.html';
  const base = manifest();
  const extra = { id: 'extra', displayName: 'Extra', kind: 'cv', ats: true, atsRisk: 'none', files: { cv: 'templates/cv-template.extra.html' }, previews: { cv: 'previews/a.png' } };
  const v2 = () => packDir(manifest({ version: '0.2.0', templates: [extra, ...base.templates] }), { 'templates/cv-template.extra.html': CV });
  const replace = () => installPack(r, { entry: reg({ version: '0.2.0', themes: 2 }), clone: cloner(v2), force: true });
  const real = fs.copyFileSync;
  let copies = 0;
  fs.copyFileSync = (...a) => { if (++copies === 2) { writeFileSync(join(r, added), 'my edit'); throw new Error('disk full'); } return real(...a); };
  syncBuiltinESMExports();
  try {
    assert.throws(replace, /disk full[\s\S]*kept a file that may be yours as templates\/demo\/cv-template\.extra\.html\.bak/);
  } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
  assert.equal(readLock(r).packs.demo.version, '0.1.0');
  assert.equal(readFileSync(join(r, `${added}.bak`), 'utf-8'), 'my edit');
  replace();
  assert.equal(readFileSync(join(r, `${added}.bak`), 'utf-8'), 'my edit');
});

test('a backup still names a set-aside pack file after its pack is removed', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  for (const name of ['cv-template.plain.html.bak', 'notes.bak']) writeFileSync(join(r, 'templates/demo', name), 'mine');
  removePack(r, 'demo');
  const { warnings, failed } = runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  assert.deepEqual(failed, []);
  assert.deepEqual(warnings.map((w) => w.split(' ')[0]), ['templates/demo/cv-template.plain.html.bak']);
});

test('a backup says when a recorded pack file is missing', () => {
  const r = root();
  installPack(r, { entry: reg(), clone: cloner(() => packDir()) });
  rmSync(join(r, 'templates/demo/cv-template.plain.html'));
  const { warnings, failed } = runBackup({ dataRoot: r, dest: mk('tpl-bk-') });
  assert.deepEqual(failed, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^templates\/demo\/cv-template\.plain\.html is recorded in templates\.lock but is missing/);
});

test('a file saved at a pack path before its copy starts is recorded, or moved out of the way', () => {
  // `before` runs ahead of copy 2, which then finds the file in its way (EEXIST).
  const failWith = (before, run) => {
    const real = fs.copyFileSync;
    let copies = 0;
    fs.copyFileSync = (from, to, ...rest) => { if (++copies === 2) before(String(to)); return real(from, to, ...rest); };
    syncBuiltinESMExports();
    try { assert.throws(run, { code: 'EEXIST' }); } finally { fs.copyFileSync = real; syncBuiltinESMExports(); }
  };
  const mine = (to) => writeFileSync(to, 'mine');

  // First install: left in place and recorded, so add --force sets it aside and finishes.
  const first = root();
  const cover = 'templates/demo/cover-letter-template.plain.html';
  failWith(mine, () => installPack(first, { entry: reg(), clone: cloner(() => packDir()) }));
  assert.equal(readFileSync(join(first, cover), 'utf-8'), 'mine');
  assert.deepEqual(installPack(first, { entry: reg(), clone: cloner(() => packDir()), force: true }).kept, [`${cover}.bak`]);
  assert.equal(readFileSync(join(first, `${cover}.bak`), 'utf-8'), 'mine');

  // Replacement, at a name only the new version has: moved to .bak, old version back.
  const second = root();
  const oneCv = { ...manifest().templates[0], kind: 'cv', files: { cv: 'templates/cv-template.plain.html' }, previews: { cv: 'previews/a.png' } };
  installPack(second, { entry: reg({ kind: ['cv'] }), clone: cloner(() => packDir(manifest({ templates: [oneCv] }))) });
  const replace = () => installPack(second, { entry: reg({ version: '0.2.0' }), clone: cloner(() => packDir(manifest({ version: '0.2.0' }))), force: true });
  failWith(mine, replace);
  assert.equal(readLock(second).packs.demo.version, '0.1.0');
  assert.equal(readFileSync(join(second, `${cover}.bak`), 'utf-8'), 'mine');
  replace();
  assert.equal(installedPacks(second)[0].version, '0.2.0');
});
