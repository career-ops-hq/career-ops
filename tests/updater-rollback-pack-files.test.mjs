// tests/updater-rollback-pack-files.test.mjs — rollback and installed template
// packs (#5951). `apply` leaves alone every file templates.lock records;
// rollback has to do the same, with and without --force, and still work as the
// way out of an update that was killed partway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tryAcquireDirLockSync } from '../lib/dir-lock.mjs';
import { MANIFEST_MODULE, targetRefForBackup } from '../update-system.mjs';
import { makeUpdaterRepo, sealProcessGitEnv } from './helpers.mjs';

sealProcessGitEnv();

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BRANCH = 'backup-pre-update-1.2.3-20260907T120000Z';
const FILE = 'templates/demo/cv-template.plain.html';
const MINE = '<h1>the pack\'s file</h1>\n';
const LOCK_MODULES = ['lib/dir-lock.mjs', 'lib/lock-path.mjs'];
const posixOnly = { skip: process.platform === 'win32' };

const tmp = [];
const mk = () => { const d = mkdtempSync(join(tmpdir(), 'co-rollback-pack-')); tmp.push(d); return d; };
test.after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

const at = (dir, rel) => join(dir, ...rel.split('/'));
const put = (dir, rel, bytes) => { mkdirSync(dirname(at(dir, rel)), { recursive: true }); writeFileSync(at(dir, rel), bytes); };
const read = (dir, rel) => readFileSync(at(dir, rel), 'utf8');
const lockText = (key = '.', files = [FILE]) => JSON.stringify({
  lockfileVersion: 1, checkouts: { [key]: { demo: { files: Object.fromEntries(files.map((f) => [f, 'sha256-x'])) } } },
});

// The backup commit holds `backup`, the update's commit `target`; a null removes
// a path. templates/base.html is in both, so every run has one file to restore.
function seed({ backup = {}, target = {}, modulesInBackup = true, resolverInBackup = true } = {}) {
  const { dir, g } = makeUpdaterRepo({ prefix: 'co-rollback-pack-' });
  tmp.push(dir);
  const paths = ['update-system.mjs', 'path-resolver.mjs', 'lib/', 'templates/', MANIFEST_MODULE];
  const copy = (file) => put(dir, file, readFileSync(join(ROOT, file)));
  copy('update-system.mjs');
  if (resolverInBackup) copy('path-resolver.mjs');
  put(dir, MANIFEST_MODULE, `export const SYSTEM_PATHS = [\n${paths.map((p) => `  ${JSON.stringify(p)},`).join('\n')}\n];\nObject.freeze(SYSTEM_PATHS);\n`);
  const commit = (files, message) => {
    for (const [rel, bytes] of Object.entries(files)) {
      if (bytes === null) g('rm', '-rq', '--', rel);
      else put(dir, rel, bytes);
    }
    g('add', '-A');
    g('commit', '-qm', message);
  };
  if (modulesInBackup) LOCK_MODULES.forEach(copy);
  commit({ 'templates/base.html': 'backup base\n', ...backup }, 'backup state');
  g('branch', BRANCH);
  if (!modulesInBackup) LOCK_MODULES.forEach(copy);
  if (!resolverInBackup) copy('path-resolver.mjs');
  commit({ 'templates/base.html': 'target base\n', ...target }, 'target state');
  g('update-ref', targetRefForBackup(BRANCH), 'HEAD');
  return { dir, g, lockDir: join(dir, 'templates.lock.lock') };
}

function rollback(dir, args = [], env = {}) {
  const childEnv = { ...process.env, CAREER_OPS_ROOT: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_GIT_TIMEOUT_MS: '10000', ...env };
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith('GIT_') && !key.startsWith('GIT_CONFIG')) delete childEnv[key];
  }
  const r = spawnSync(process.execPath, ['update-system.mjs', 'rollback', ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: childEnv });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}

const rolledBack = (dir, r) => {
  assert.equal(r.status, 0, r.output);
  assert.equal(read(dir, 'templates/base.html'), 'backup base\n');
};
const untouched = (dir, r) => {
  assert.equal(r.status, 1, r.output);
  assert.equal(read(dir, 'templates/base.html'), 'target base\n');
  assert.equal(read(dir, FILE), MINE);
};

for (const args of [[], ['--force']]) {
  const how = args.length ? 'rollback --force' : 'a plain rollback';

  test(`${how} does not replace a recorded pack file the backup also ships, committed or not`, () => {
    for (const committed of [false, true]) {
      const { dir, g, lockDir } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
      put(dir, FILE, MINE);
      if (committed) { g('add', '-f', FILE); g('commit', '-qm', 'my pack'); }
      put(dir, 'templates.lock', lockText());
      const r = rollback(dir, args);
      rolledBack(dir, r);
      assert.equal(read(dir, FILE), MINE);
      assert.ok(r.output.includes(`${FILE} is an installed template pack file`), r.output);
      assert.ok(!existsSync(lockDir), 'the install lock was left behind');
    }
  });

  test(`${how} does not remove a recorded pack file only the update shipped`, () => {
    const { dir, g } = seed({ target: { [FILE]: MINE, 'templates/new.html': 'new\n' } });
    put(dir, 'templates.lock', lockText());
    rolledBack(dir, rollback(dir, args));
    assert.equal(read(dir, FILE), MINE);
    assert.notEqual(g('ls-files', '--', FILE), '');
    assert.ok(!existsSync(at(dir, 'templates/new.html')));
  });

  test(`${how} reads templates.lock from a separate data root`, () => {
    const { dir } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
    const dataRoot = join(mk(), 'data');
    put(dir, FILE, MINE);
    put(dataRoot, 'templates.lock', lockText(['..', '..', dir.split(/[\\/]/).pop()].join('/')));
    rolledBack(dir, rollback(dir, args, { CAREER_OPS_ROOT: dataRoot }));
    assert.equal(read(dir, FILE), MINE);
  });

  test(`${how} leaves a pack folder in place where the backup ships a file`, () => {
    for (const shipped of ['templates/demo', 'templates/DEMO']) {
      const { dir } = seed({ backup: { [shipped]: 'a file\n' }, target: { [shipped]: null } });
      put(dir, FILE, MINE);
      put(dir, 'templates.lock', lockText());
      rolledBack(dir, rollback(dir, args));
      assert.equal(read(dir, FILE), MINE);
    }
  });

  test(`${how} leaves a pack file in place where the backup ships a folder`, () => {
    const { dir } = seed({ backup: { [`${FILE}/index.html`]: 'shipped\n' }, target: { [FILE]: null } });
    put(dir, FILE, MINE);
    put(dir, 'templates.lock', lockText());
    rolledBack(dir, rollback(dir, args));
    assert.equal(read(dir, FILE), MINE);
  });

  // The folder moved elsewhere and linked back: replacing the link would take
  // the pack from its path without writing any file of its own.
  test(`${how} keeps a symlinked pack folder`, posixOnly, () => {
    for (const shipped of ['templates/demo', FILE, 'templates/demo/other.html']) {
      const { dir } = seed({ backup: { [shipped]: 'shipped\n' }, target: { [shipped]: null } });
      const moved = mk();
      put(moved, 'cv-template.plain.html', MINE);
      symlinkSync(moved, at(dir, 'templates/demo'));
      put(dir, 'templates.lock', lockText());
      rolledBack(dir, rollback(dir, args));
      assert.ok(lstatSync(at(dir, 'templates/demo')).isSymbolicLink(), shipped);
      assert.equal(read(dir, FILE), MINE);
      assert.deepEqual(readdirSync(moved), ['cv-template.plain.html']);
    }
  });

  test(`${how} keeps a pack file the backup spells in another letter case`, (t) => {
    const shipped = FILE.replace('cv-', 'CV-');
    const { dir } = seed({ backup: { [shipped]: 'shipped\n' }, target: { [shipped]: null } });
    put(dir, FILE, MINE);
    if (!existsSync(at(dir, shipped))) { t.skip('case-sensitive filesystem'); return; }
    put(dir, 'templates.lock', lockText());
    rolledBack(dir, rollback(dir, args));
    assert.equal(read(dir, FILE), MINE);
  });

  test(`${how} waits for no install: a held lock stops it, and it says what to do`, () => {
    const { dir, lockDir } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
    put(dir, FILE, MINE);
    const busy = tryAcquireDirLockSync(lockDir, { staleMs: 30_000 });
    try {
      const r = rollback(dir, args);
      untouched(dir, r);
      assert.match(r.output, /so the rollback stopped\. Nothing was changed\. Run it again when that has finished\./);
      assert.ok(r.output.includes('templates.lock.lock'), r.output);
      assert.ok(existsSync(lockDir), 'another process\'s lock was removed');
    } finally {
      busy.release();
    }
  });

  test(`${how} stops at a templates.lock it cannot read, and works once it is moved aside`, () => {
    const { dir, lockDir } = seed();
    put(dir, FILE, MINE);
    put(dir, 'templates.lock', '{ not json');
    const r = rollback(dir, args);
    untouched(dir, r);
    assert.match(r.output, /templates\.lock could not be read .*Nothing was changed.*move it aside/s);
    assert.ok(!existsSync(lockDir), 'the install lock was left behind');
    renameSync(join(dir, 'templates.lock'), join(dir, 'templates.lock.old'));
    rolledBack(dir, rollback(dir, args));
  });
}

test('a pack file no templates.lock records still needs --force, which saves a copy', () => {
  const { dir, lockDir } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
  put(dir, FILE, MINE);
  const refused = rollback(dir);
  untouched(dir, refused);
  assert.match(refused.output, /uncommitted changes to 1 system file/);
  assert.ok(!existsSync(lockDir), 'a refused rollback left the install lock behind');
  rolledBack(dir, rollback(dir, ['--force']));
  assert.equal(read(dir, FILE), 'shipped\n');
  const runs = join(dir, '.git/career-ops/rollback');
  assert.equal(read(join(runs, readdirSync(runs)[0]), FILE), MINE);
});

// The process that held the lock is gone, so its lock must not block the way out.
function leaveStaleLock(dir) {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  put(dir, 'templates.lock.lock/owner.json', JSON.stringify({ pid: dead, token: 'killed', started_at: new Date().toISOString() }));
  put(dir, '.update-lock', new Date().toISOString());
}

test('after a killed update, rollback clears its lock, restores the backup and keeps the packs', () => {
  const { dir, lockDir } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
  put(dir, FILE, MINE);
  put(dir, 'templates.lock', lockText());
  leaveStaleLock(dir);
  rolledBack(dir, rollback(dir));
  assert.equal(read(dir, FILE), MINE);
  assert.ok(!existsSync(lockDir));
});

// A killed first update can leave the updater in place without the modules the
// installer locks with, or half of one. The installer imports them too, so there
// is nothing to lock out, and rollback must still work.
test('rollback works where the lock modules are missing or half-written', () => {
  // An empty file loads, but exports nothing.
  for (const leave of [(file) => rmSync(file), (file) => writeFileSync(file, 'import {'), (file) => writeFileSync(file, '')]) {
    const { dir } = seed({ modulesInBackup: false, backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
    put(dir, FILE, MINE);
    put(dir, 'templates.lock', lockText());
    leaveStaleLock(dir);
    for (const file of LOCK_MODULES) leave(at(dir, file));
    rolledBack(dir, rollback(dir, ['--force']));
    assert.equal(read(dir, FILE), MINE);
  }
});

// apply() records the target before it verifies it, so after a refused update
// the ref can name a commit nothing in this install has accepted.
test('rollback runs no code from the recorded target', () => {
  for (const missing of [false, true]) {
    const { dir, g } = seed({ modulesInBackup: !missing });
    const good = g('rev-parse', 'HEAD');
    for (const file of LOCK_MODULES) put(dir, file, `import { writeFileSync } from 'node:fs';\nwriteFileSync('ran-target-code', '');\n`);
    g('commit', '-qam', 'a target the update refused');
    g('update-ref', targetRefForBackup(BRANCH), 'HEAD');
    g('reset', '-q', '--hard', good);
    if (missing) for (const file of LOCK_MODULES) rmSync(at(dir, file));
    rolledBack(dir, rollback(dir, ['--force']));
    assert.ok(!existsSync(join(dir, 'ran-target-code')), missing ? 'modules missing' : 'modules on disk');
  }
});

// Without a working path-resolver.mjs, rollback cannot tell where templates.lock
// is, and guessing could cost a pack that another data root records.
test('rollback stops when path-resolver.mjs is damaged or gone, and the way on that it gives works', () => {
  for (const damage of ['import {', '', null]) {
    const { dir, g } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: null } });
    const dataRoot = join(mk(), 'data');
    put(dir, FILE, MINE);
    put(dataRoot, 'templates.lock', lockText(['..', '..', dir.split(/[\\/]/).pop()].join('/')));
    if (damage === null) rmSync(at(dir, 'path-resolver.mjs')); else put(dir, 'path-resolver.mjs', damage);
    const r = rollback(dir, ['--force'], { CAREER_OPS_ROOT: dataRoot });
    untouched(dir, r);
    const fix = `git checkout ${BRANCH} -- path-resolver.mjs`;
    assert.ok(r.output.includes(fix), r.output);
    g(...fix.split(' ').slice(1));
    rolledBack(dir, rollback(dir, ['--force'], { CAREER_OPS_ROOT: dataRoot }));
    assert.equal(read(dir, FILE), MINE);
  }
});

test('a backup from before path-resolver.mjs still rolls back, damaged copy or none', () => {
  // The update was committed: HEAD has the file, the backup does not.
  const committed = seed({ resolverInBackup: false });
  put(committed.dir, 'path-resolver.mjs', 'import {');
  const r = rollback(committed.dir, ['--force']);
  assert.equal(r.status, 1, r.output);
  const fix = 'git checkout HEAD -- path-resolver.mjs';
  assert.ok(r.output.includes(fix), r.output);
  committed.g(...fix.split(' ').slice(1));
  rolledBack(committed.dir, rollback(committed.dir, ['--force']));

  // The update was killed before its commit: neither has it.
  const killed = seed({ resolverInBackup: false });
  killed.g('update-ref', 'HEAD', BRANCH);
  put(killed.dir, 'path-resolver.mjs', 'import {');
  const stopped = rollback(killed.dir, ['--force']);
  assert.equal(stopped.status, 1, stopped.output);
  assert.match(stopped.output, /Move path-resolver\.mjs aside, then run rollback again/);
  renameSync(at(killed.dir, 'path-resolver.mjs'), at(killed.dir, 'path-resolver.old'));
  rolledBack(killed.dir, rollback(killed.dir, ['--force']));
});

test('a folder the lock cannot be made in is reported as that', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const { dir } = seed();
  symlinkSync(join(dir, 'gone', 'templates.lock'), join(dir, 'templates.lock'));
  assert.match(rollback(dir).output, /Rollback failed: cannot lock templates\.lock: /);
  rmSync(join(dir, 'templates.lock'));
  chmodSync(dir, 0o555);
  try {
    const { output } = rollback(dir);
    assert.match(output, /Rollback failed: cannot lock templates\.lock: EACCES/);
    assert.doesNotMatch(output, /being installed/);
  } finally {
    chmodSync(dir, 0o755);
  }
});

test('rollback leaves alone the pack files a symlinked templates.lock records, and stops when the link leads nowhere', posixOnly, () => {
  const { dir } = seed({ backup: { [FILE]: 'shipped\n' }, target: { [FILE]: MINE } });
  const store = join(mk(), 'packs.json');
  symlinkSync(store, join(dir, 'templates.lock'));
  const r = rollback(dir, ['--force']);
  untouched(dir, r);
  assert.match(r.output, /templates\.lock could not be read/);
  writeFileSync(store, lockText());
  rolledBack(dir, rollback(dir, ['--force']));
  assert.equal(read(dir, FILE), MINE);
});
