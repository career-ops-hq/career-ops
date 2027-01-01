#!/usr/bin/env node
/**
 * updater-apply-e2e-guards.test.mjs — apply()'s high-stakes guards, run, not read.
 *
 * update-system.mjs apply() is not exported, so updater-migration-tests.mjs
 * pinned these guards with regexes over its source. A regex matches an
 * inverted or misplaced branch as readily as the right one, and fails on a
 * harmless rewording. Each check here runs the real `apply`
 * against a local upstream instead and asserts what the user would see:
 *
 *   - a target older than the installed version is refused, nothing changes (#3052)
 *   - a target that does not descend from what GitHub reports for the ref is
 *     refused, nothing changes (#3052)
 *   - the completion banner names the version that was installed (#3052)
 *   - uncommitted work is saved to a WIP stash ref before the update (#915)
 *   - a target path that did not materialize makes apply exit 1 with
 *     "Update incomplete", not "Update complete" (#1998)
 *   - a kept local edit to a system file stays out of the update commit (#2337)
 *   - `--force` does not overwrite a file templates.lock records for a template pack (#5951)
 *   - the first update that brings the pack installer already locks it out (#5951)
 *   - the .gitignore and overlay writes, which run before `npm install`, work in
 *     an install with no js-yaml
 *
 * Same harness as updater-expect-sha-e2e.test.mjs: the installation is a copy
 * of this tree, the upstream is a local bare repository reached through
 * url.<base>.insteadOf, and a preload answers curl and npm from inside the
 * updater process, so no network is used on any platform.
 */
import { execFileSync, spawnSync } from 'child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { pass, fail, sealProcessGitEnv } from './helpers.mjs';
import { tryAcquireDirLockSync } from '../lib/dir-lock.mjs';

// Before anything reads process.env: an inherited GIT_DIR or GIT_INDEX_FILE
// would point the fixture's git runs, and the updater's, at another repository.
sealProcessGitEnv();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CANON = 'https://github.com/career-ops-hq/career-ops.git';
const base = mkdtempSync(join(tmpdir(), 'co-apply-guards-'));
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(base, 'no-global-config'),
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
  // Committing this whole tree leaves enough loose objects for git to start its
  // maintenance in the background, which packs and deletes them while the clone
  // below copies them: "failed to copy file ... No such file or directory".
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tail = (r) => `${r.stdout}${r.stderr}`.slice(-400);

console.log('\n🧪 Testing apply guards end to end against a local upstream...');

try {
  // Installation: this tree's tracked files, committed as the base, plus one
  // tracked file of the user's own outside every manifest.
  const inst = join(base, 'inst');
  mkdirSync(inst);
  const tracked = execFileSync('git', ['-c', `safe.directory=${ROOT}`, 'ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 << 20 }).toString().split('\0').filter(Boolean);
  for (const f of tracked) {
    const src = join(ROOT, f);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(join(inst, f)), { recursive: true });
    cpSync(src, join(inst, f));
  }
  const USER_NOTE = 'e2e-user-notes/notes.md';
  mkdirSync(join(inst, 'e2e-user-notes'));
  writeFileSync(join(inst, USER_NOTE), 'committed note\n');
  // A tracked file under a pack folder that upstream shipped and later releases
  // drop, so the stale-file prune has one to consider (#5951).
  const PACK_DIR = 'templates/e2e-pack';
  const RETIRED_PACK_FILE = `${PACK_DIR}/cv-template.retired.html`;
  mkdirSync(join(inst, PACK_DIR), { recursive: true });
  writeFileSync(join(inst, RETIRED_PACK_FILE), '<h1>retired</h1>\n');
  git(inst, 'init', '-q', '-b', 'main');
  git(inst, 'add', '-A');
  git(inst, 'add', '-f', RETIRED_PACK_FILE);
  git(inst, 'commit', '-q', '-m', 'installed');
  const installedSha = git(inst, 'rev-parse', 'HEAD');
  const installedVersion = readFileSync(join(inst, 'VERSION'), 'utf-8').trim().split(/\s+/)[0];
  const [maj, min] = installedVersion.split('.').map(Number);

  // Upstream: a bare repo that starts at the installed commit. publish() commits
  // a tree with the given VERSION on top of `from` and forces main to it.
  const bare = join(base, 'upstream.git');
  git(base, 'clone', '-q', '--bare', inst, bare);
  const work = join(base, 'work');
  git(base, 'clone', '-q', bare, work);
  // A system file every target ships, edited per release so the update has
  // something to check out besides VERSION.
  const SYSTEM_FILE = 'modes/update.md';
  // Under a directory entry of SYSTEM_PATHS, so the target ships it without a
  // manifest change.
  const NEW_SYSTEM_FILE = 'modes/pdf/e2e-guards-added.md';
  // An existing file under the same directory entry. A kept local edit there is
  // what the update commit's exclusion specs exist for: the directory entry is
  // staged whole, so without them the kept edit would be swept into the commit.
  const DIR_SYSTEM_FILE = 'modes/pdf/hm-audit.md';
  const publish = (version, { from = installedSha, addFile = false, ignoreRule = '' } = {}) => {
    git(work, 'checkout', '-q', '--detach', from);
    writeFileSync(join(work, 'VERSION'), `${version}\n`);
    writeFileSync(join(work, SYSTEM_FILE), `${readFileSync(join(work, SYSTEM_FILE), 'utf-8')}\n<!-- fixture release ${version} -->\n`);
    if (addFile) writeFileSync(join(work, NEW_SYSTEM_FILE), `# added in ${version}\n`);
    if (ignoreRule) writeFileSync(join(work, '.gitignore'), `${readFileSync(join(work, '.gitignore'), 'utf-8')}\n${ignoreRule}\n`);
    writeFileSync(join(work, DIR_SYSTEM_FILE), `${readFileSync(join(work, DIR_SYSTEM_FILE), 'utf-8')}\n<!-- fixture release ${version} -->\n`);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', `release ${version}`);
    const sha = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', '--force', 'origin', `${sha}:refs/heads/main`);
    return sha;
  };
  const reset = (dir) => {
    git(dir, 'reset', '-q', '--hard', installedSha);
    git(dir, 'clean', '-qfdx', '--', 'modes');
    for (const b of git(dir, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n').filter(Boolean)) git(dir, 'branch', '-D', b);
    for (const r of git(dir, 'for-each-ref', '--format=%(refname)', 'refs/career-ops', 'refs/backup-pre-update-wip').split('\n').filter(Boolean)) git(dir, 'update-ref', '-d', r);
    rmSync(join(dir, '.update-lock'), { force: true });
  };

  // The preload stands in for curl, npm and, for the #1998 check, a checkout
  // that reports success without writing one file. NODE_OPTIONS carries it into
  // the self-bootstrap re-exec. update-system.mjs binds these names at import,
  // after the preload has run.
  //   CO_TEST_REF_SHA_FILE  if present, the SHA the GitHub ref API reports for
  //                         heads/main; otherwise the API is unreachable.
  //   CO_TEST_DROP_FILE     if set, deleted from the worktree right after any
  //                         `git checkout <sha> -- ...` whose pathspecs cover it.
  //   CO_TEST_PACK_LOCK     if set, whether this path exists is logged when a
  //                         checkout that names a file under templates/ runs.
  //   CO_TEST_REMOVE_PACK   if set, a script that removes a pack, run in
  //                         another process, while dependencies install.
  //   CO_TEST_ADD_PACK      if set, a script that adds a pack, run in another
  //                         process once, after the checkout and before the prune.
  const mockLog = join(base, 'mock-calls.log');
  const refShaFile = join(base, 'ref-sha');
  const preload = join(base, 'mock-child-process.cjs');
  writeFileSync(preload, `
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const log = (line) => fs.appendFileSync(process.env.CO_TEST_MOCK_LOG, line + '\\n');
const realExecFile = cp.execFile;
const realExecFileSync = cp.execFileSync;
const realExecSync = cp.execSync;
cp.execFile = function (file, args, opts, cb) {
  if (file !== 'curl') return realExecFile.apply(this, arguments);
  const done = typeof opts === 'function' ? opts : cb;
  const url = String((args || []).slice(-1)[0]);
  log('curl ' + url);
  if (url.endsWith('/git/ref/heads/main') && fs.existsSync(process.env.CO_TEST_REF_SHA_FILE)) {
    const sha = fs.readFileSync(process.env.CO_TEST_REF_SHA_FILE, 'utf-8').trim();
    setImmediate(() => done(null, JSON.stringify({ object: { sha } }), ''));
  } else {
    setImmediate(() => done(Object.assign(new Error('curl failed'), { code: 22 }), '', ''));
  }
  return { kill() {}, on() {} };
};
cp.execFileSync = function (file, args) {
  const drop = process.env.CO_TEST_DROP_FILE;
  const specs = Array.isArray(args) && args.includes('checkout') ? args.slice(args.indexOf('--') + 1) : [];
  if (process.env.CO_TEST_PACK_LOCK && specs.some((s) => s.startsWith('templates/'))) log('pack lock held: ' + fs.existsSync(process.env.CO_TEST_PACK_LOCK));
  // The prune reads the target's file list with exactly these arguments.
  const pruning = file === 'git' && Array.isArray(args) && args.length === 4 && args.slice(0, 3).join(' ') === 'ls-tree -r --name-only';
  if (process.env.CO_TEST_ADD_PACK && pruning && !globalThis.coTestAdded) {
    globalThis.coTestAdded = true;
    const r = cp.spawnSync(process.execPath, ['--input-type=module', '-e', process.env.CO_TEST_ADD_PACK], { encoding: 'utf-8', env: { ...process.env, NODE_OPTIONS: '' } });
    log('add during update: ' + (r.stdout + r.stderr).trim());
  }
  const out = realExecFileSync.apply(this, arguments);
  if (drop && file === 'git' && specs.some((s) => s === drop || drop.startsWith(s.endsWith('/') ? s : s + '/'))) {
    fs.rmSync(path.join(process.cwd(), drop), { force: true });
    log('dropped ' + drop);
  }
  return out;
};
cp.execSync = function (command) {
  if (/^(npm install|npx playwright install)\\b/.test(String(command))) {
    log('exec ' + command);
    if (process.env.CO_TEST_REMOVE_PACK && /^npm install/.test(String(command))) {
      const r = cp.spawnSync(process.execPath, ['--input-type=module', '-e', process.env.CO_TEST_REMOVE_PACK], { encoding: 'utf-8', env: { ...process.env, NODE_OPTIONS: '' } });
      log('remove during install: ' + (r.stdout + r.stderr).trim());
    }
    return Buffer.alloc(0);
  }
  return realExecSync.apply(this, arguments);
};
`);

  const env = {
    ...gitEnv,
    CO_TEST_MOCK_LOG: mockLog,
    CO_TEST_REF_SHA_FILE: refShaFile,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(preload.replace(/\\/g, '/'))}`.trim(),
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_2: `url.${bare}.insteadOf`,
    GIT_CONFIG_VALUE_2: CANON,
  };
  const run = (cwd, args, extraEnv = {}) => spawnSync(process.execPath, ['update-system.mjs', ...args], { cwd, env: { ...env, ...extraEnv }, encoding: 'utf-8', timeout: 120000 });
  const apply = (cwd, extraEnv) => run(cwd, ['apply', '--confirm', '--channel', 'main'], extraEnv);
  const versionOf = (dir) => readFileSync(join(dir, 'VERSION'), 'utf-8').trim().split(/\s+/)[0];
  const state = (dir) => `${git(dir, 'rev-parse', 'HEAD')}|${readFileSync(join(dir, 'VERSION'), 'utf-8').trim()}|${git(dir, 'status', '--porcelain')}`;
  const before = state(inst);
  const next = `${maj}.${min + 1}.0`;

  // ── #3052: a target older than the installed version is refused ──────────
  {
    // X.0.0 has no older minor: the previous major is older too.
    if (min === 0 && maj === 0) throw new Error(`installed VERSION ${installedVersion} has no older version to publish`);
    publish(min > 0 ? `${maj}.${min - 1}.0` : `${maj - 1}.99.0`);
    const r = apply(inst);
    if (r.status !== 0 && /is older than installed .*refusing/.test(r.stdout + r.stderr) && !/Update complete/.test(r.stdout) && state(inst) === before) {
      pass('a target older than the installed version is refused and no tracked file changed (#3052)');
    } else {
      fail(`an older target was not refused cleanly (status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
  }

  // ── #3052: a target that does not descend from the API's ref is refused ──
  {
    const target = publish(next);
    // A commit the fetch never sees: GitHub "reports" a main that the fetched
    // tree does not descend from.
    git(work, 'checkout', '-q', '--detach', installedSha);
    writeFileSync(join(work, 'e2e-unrelated.txt'), 'other\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'unrelated');
    const reported = git(work, 'rev-parse', 'HEAD');
    writeFileSync(refShaFile, `${reported}\n`);
    const r = apply(inst);
    rmSync(refShaFile, { force: true });
    if (r.status !== 0 && /does not descend from upstream main/.test(r.stdout + r.stderr) && state(inst) === before) {
      pass('a target that does not descend from the ref GitHub reports is refused and no tracked file changed (#3052)');
    } else {
      fail(`a target off the reported ref was not refused cleanly (status ${r.status}) ${tail(r)}`);
    }
    // The refused run cut a backup branch named to the second; clear it so the
    // next run cannot collide with it.
    reset(inst);
    // Non-vacuity: with the API reporting the fetched commit itself, the same
    // target installs.
    writeFileSync(refShaFile, `${target}\n`);
    const ok = apply(inst);
    rmSync(refShaFile, { force: true });
    if (ok.status === 0 && git(inst, 'rev-parse', `HEAD:${SYSTEM_FILE}`) === git(bare, 'rev-parse', `${target}:${SYSTEM_FILE}`)) {
      pass('the same target installs when the reported ref matches it');
    } else {
      fail(`the matching target did not install (status ${ok.status}) ${tail(ok)}`);
    }
    reset(inst);
  }

  // ── #3052 banner and #915 WIP stash, on one successful update ────────────
  {
    publish(next);
    writeFileSync(join(inst, USER_NOTE), 'uncommitted edit\n');
    const r = apply(inst);
    const out = r.stdout + r.stderr;
    if (r.status === 0 && out.includes(`Update complete: v${installedVersion} → v${next}`)
      && versionOf(inst) === next) {
      pass('the completion banner names the installed target version (#3052)');
    } else {
      fail(`the completion banner did not report v${installedVersion} → v${next} (status ${r.status}) ${tail(r)}`);
    }
    let wip = null;
    try { wip = git(inst, 'show', `refs/backup-pre-update-wip/${installedVersion}:${USER_NOTE}`); } catch { /* reported below */ }
    if (wip === 'uncommitted edit') pass('uncommitted work is saved to the WIP stash ref before the update (#915)');
    else fail(`refs/backup-pre-update-wip/${installedVersion} does not hold the uncommitted edit (got ${JSON.stringify(wip)})`);
    if (readFileSync(join(inst, USER_NOTE), 'utf-8') === 'uncommitted edit\n') pass('the uncommitted edit itself is left in place');
    else fail('the update touched an uncommitted edit outside the manifest');
    reset(inst);
  }

  // ── #2337: an uncommitted local edit to a system file is kept out of the
  //    update commit ──────────────────────────────────────────────────────
  {
    publish(next);
    const local = `${readFileSync(join(inst, DIR_SYSTEM_FILE), 'utf-8')}\n<!-- this install's own uncommitted fix -->\n`;
    writeFileSync(join(inst, DIR_SYSTEM_FILE), local);
    const r = apply(inst);
    const out = r.stdout + r.stderr;
    const bak = join(inst, `${DIR_SYSTEM_FILE}.bak`);
    if (r.status === 0 && out.includes(`${DIR_SYSTEM_FILE}  (local copy saved: ${DIR_SYSTEM_FILE}.bak)`)
      && existsSync(bak) && readFileSync(bak, 'utf-8') === local
      && readFileSync(join(inst, DIR_SYSTEM_FILE), 'utf-8') === local
      && git(inst, 'rev-parse', `HEAD:${DIR_SYSTEM_FILE}`) === git(inst, 'rev-parse', `${installedSha}:${DIR_SYSTEM_FILE}`)
      && versionOf(inst) === next) {
      pass('a kept local edit stays on disk and out of the update commit, and the rest of the update lands (#2337)');
    } else {
      fail(`the kept local edit was committed, overwritten or blocked the update (status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
    rmSync(join(inst, `${DIR_SYSTEM_FILE}.bak`), { force: true });
  }

  // ── #5951: a release that ships a path an installed template pack holds ────
  {
    const PACK_FILE = `${PACK_DIR}/cv-template.e2e.html`;
    const mine = '<h1>the pack\'s file</h1>\n';
    const lock = (key) => JSON.stringify({ lockfileVersion: 1, checkouts: { [key]: { 'e2e-pack': { files: { [PACK_FILE]: 'sha256-x', [RETIRED_PACK_FILE]: 'sha256-y' } } } } });
    git(work, 'checkout', '-q', '--detach', installedSha);
    writeFileSync(join(work, 'VERSION'), `${next}\n`);
    mkdirSync(join(work, dirname(PACK_FILE)), { recursive: true });
    writeFileSync(join(work, PACK_FILE), '<h1>upstream\'s file</h1>\n');
    // templates/*/ is gitignored, so a plain add would ship no collision.
    git(work, 'add', '-f', 'VERSION', PACK_FILE);
    git(work, 'rm', '-q', RETIRED_PACK_FILE);
    git(work, 'commit', '-q', '-m', `release ${next}`);
    const target = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', '--force', 'origin', `${target}:refs/heads/main`);
    git(bare, 'cat-file', '-e', `${target}:${PACK_FILE}`);

    const dataRoot = join(base, 'pack-data-root');
    mkdirSync(dataRoot);
    // The suite pins CAREER_OPS_ROOT at a sandbox, so each run names its data root.
    const packLock = join(inst, 'templates.lock.lock');
    const forceApply = (root) => run(inst, ['apply', '--force', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CO_TEST_PACK_LOCK: packLock });
    for (const [label, lockDir, key] of [
      ['in the checkout', inst, '.'],
      ['in a separate data root', dataRoot, '../inst'],
    ]) {
      mkdirSync(join(inst, dirname(PACK_FILE)), { recursive: true });
      writeFileSync(join(inst, PACK_FILE), mine);
      writeFileSync(join(lockDir, 'templates.lock'), lock(key));
      const r = forceApply(lockDir);
      const out = r.stdout + r.stderr;
      const kept = existsSync(join(inst, PACK_FILE)) ? readFileSync(join(inst, PACK_FILE), 'utf-8') : null;
      const committed = git(inst, 'ls-tree', '--name-only', 'HEAD', '--', PACK_FILE);
      if (r.status === 0 && kept === mine && versionOf(inst) === next && committed === ''
        && !existsSync(join(inst, `${PACK_FILE}.bak`)) && out.includes(`Keeping installed template pack file(s): ${PACK_FILE}`)) {
        pass(`--force keeps an installed pack file a release also ships, with templates.lock ${label} (#5951)`);
      } else {
        fail(`--force did not keep the installed pack file, templates.lock ${label} (status ${r.status}, file ${JSON.stringify(kept)}) ${tail(r)}`);
      }
      if (existsSync(join(inst, RETIRED_PACK_FILE)) && !out.includes(`Pruned stale system file: ${RETIRED_PACK_FILE}`)) {
        pass(`an installed pack file upstream no longer ships is not pruned, with templates.lock ${label} (#5951)`);
      } else {
        fail(`an installed pack file was pruned as stale, templates.lock ${label} ${tail(r)}`);
      }
      rmSync(join(lockDir, 'templates.lock'), { force: true });
      rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
      reset(inst);
    }

    // A pack file no readable record names is any other local file: kept with a
    // .bak, and replaced by --force, which is what --force is for.
    for (const [label, otherRoot] of [['is missing', null], ['is in another data root', dataRoot]]) {
      for (const force of [false, true]) {
        mkdirSync(join(inst, dirname(PACK_FILE)), { recursive: true });
        writeFileSync(join(inst, PACK_FILE), mine);
        if (otherRoot) writeFileSync(join(otherRoot, 'templates.lock'), lock('../inst'));
        const r = force ? forceApply(inst) : run(inst, ['apply', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: inst, CAREER_OPS_DATA_DIR: '' });
        const read = (f) => (existsSync(join(inst, f)) ? readFileSync(join(inst, f), 'utf-8') : null);
        const wanted = force ? '<h1>upstream\'s file</h1>\n' : mine;
        if (r.status === 0 && read(PACK_FILE) === wanted && read(`${PACK_FILE}.bak`) === mine
          && (r.stdout + r.stderr).includes(`${PACK_FILE}  (local copy saved: ${PACK_FILE}.bak)`)) {
          pass(`${force ? '--force replaces' : 'a plain update keeps'} a pack file whose templates.lock ${label}, and saves a .bak (#5951)`);
        } else {
          fail(`${force ? '--force' : 'a plain update'} with a pack file whose templates.lock ${label}: status ${r.status}, file ${JSON.stringify(read(PACK_FILE))}, .bak ${JSON.stringify(read(`${PACK_FILE}.bak`))} ${tail(r)}`);
        }
        rmSync(join(dataRoot, 'templates.lock'), { force: true });
        rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
        reset(inst);
      }
    }

    // A recorded pack file that is gone from disk is checked out like any other.
    // Removing the pack before the update has committed it would take it away again.
    {
      writeFileSync(join(inst, 'templates.lock'), lock('.'));
      const removeScript = `const { removePack } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'lib/templates-install.mjs')).href)});
        try { removePack(${JSON.stringify(inst)}, 'e2e-pack', { force: true }); console.log('removed'); } catch (err) { console.log('refused: ' + err.message); }`;
      const r = run(inst, ['apply', '--force', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: inst, CAREER_OPS_DATA_DIR: '', CO_TEST_REMOVE_PACK: removeScript });
      const removal = readFileSync(mockLog, 'utf-8').match(/remove during install: .*/)?.[0] || '';
      if (/^remove during install: refused: .*in use by another/.test(removal) && r.status === 0 && (r.stdout + r.stderr).includes('Update complete') && existsSync(join(inst, PACK_FILE))) {
        pass('a pack cannot be removed until the update has checked what it installed (#5951)');
      } else {
        fail(`a pack was removed under a running update (${JSON.stringify(removal)}, status ${r.status}) ${tail(r)}`);
      }
      rmSync(join(inst, 'templates.lock'), { force: true });
      rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
      reset(inst);
    }

    // The first update that brings the installer: neither it nor the modules it
    // locks with are on disk when the update starts. The pack holds a path
    // upstream retired and git still tracks, which is what the prune deletes.
    {
      git(work, 'rm', '-q', '-r', PACK_DIR);
      git(work, 'commit', '-q', '-m', `release ${next}, with nothing in the pack folder`);
      git(work, 'push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
      const installerFiles = ['templates.mjs', 'lib/templates-install.mjs', 'lib/dir-lock.mjs', 'lib/lock-path.mjs'];
      git(inst, 'rm', '-q', ...installerFiles);
      git(inst, 'commit', '-q', '-m', 'a release from before template packs');
      rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
      const pack = join(base, 'pack');
      for (const [rel, body] of Object.entries({
        'pack.json': JSON.stringify({
          packVersion: 1, id: 'e2e-pack', name: 'career-ops-template-e2e-pack', displayName: 'E2E', description: 'd', author: 'a', license: 'MIT', version: '0.1.0',
          templates: [{ id: 'retired', displayName: 'R', kind: 'cv', ats: true, atsRisk: 'none', files: { cv: 'templates/cv-template.retired.html' }, previews: { cv: 'previews/a.png' } }],
        }),
        'templates/cv-template.retired.html': '<html><body><h1>{{NAME}}</h1><h2>{{SECTION_EXPERIENCE}}</h2>{{EXPERIENCE}}<h2>{{SECTION_EDUCATION}}</h2>{{EDUCATION}}</body></html>',
        'previews/a.png': 'x',
      })) {
        mkdirSync(dirname(join(pack, rel)), { recursive: true });
        writeFileSync(join(pack, rel), body);
      }
      // Only once the update has checked the installer out. This tree's copy of
      // it runs, because the fixture has no node_modules for its own to import.
      const addScript = `import { cpSync, existsSync, mkdtempSync } from 'node:fs';
        if (!existsSync(${JSON.stringify(join(inst, 'lib/templates-install.mjs'))})) throw new Error('no installer yet');
        const { installPack } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'lib/templates-install.mjs')).href)});
        const clone = () => { const d = mkdtempSync(${JSON.stringify(join(base, 'clone-'))}); cpSync(${JSON.stringify(pack)}, d, { recursive: true }); return d; };
        try { installPack(${JSON.stringify(inst)}, { repoUrl: 'https://github.com/someone/career-ops-template-e2e-pack', sha: ${JSON.stringify('b'.repeat(40))}, clone }); console.log('added'); } catch (err) { console.log('refused: ' + err.message); }`;
      const r = run(inst, ['apply', '--force', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: inst, CAREER_OPS_DATA_DIR: '', CO_TEST_ADD_PACK: addScript });
      const added = readFileSync(mockLog, 'utf-8').match(/add during update: .*/)?.[0] || '';
      if (/^add during update: refused: .*in use by another/.test(added) && r.status === 0 && (r.stdout + r.stderr).includes('Update complete')
        && installerFiles.every((f) => existsSync(join(inst, f))) && !existsSync(packLock)) {
        pass('a pack cannot be added while the first update that brings the installer runs (#5951)');
      } else {
        fail(`the first update did not lock out the installer it brought (${JSON.stringify(added)}, pack file: ${existsSync(join(inst, RETIRED_PACK_FILE))}, status ${r.status}) ${tail(r)}`);
      }
      const after = spawnSync(process.execPath, ['--input-type=module', '-e', addScript], { encoding: 'utf-8', env: { ...process.env, NODE_OPTIONS: '' } });
      if (after.stdout.trim() === 'added' && existsSync(join(inst, RETIRED_PACK_FILE))) {
        pass('the same pack can be added once that update has finished (#5951)');
      } else {
        fail(`the pack could not be added after the first update: ${after.stdout}${after.stderr}`);
      }
      git(work, 'push', '-q', '--force', 'origin', `${target}:refs/heads/main`);
      rmSync(join(inst, 'templates.lock'), { force: true });
      rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
      reset(inst);
    }

    const held = readFileSync(mockLog, 'utf-8').match(/pack lock held: \w+/g) || [];
    if (held.length > 0 && held.every((l) => l.endsWith('true')) && !existsSync(packLock)) {
      pass('the template install lock is held while templates/ is checked out, and released afterwards (#5951)');
    } else {
      fail(`the template install lock was not held through the checkout, or was left behind (${JSON.stringify(held)}, left: ${existsSync(packLock)})`);
    }

    // An install in progress: its pack may not be in templates.lock yet.
    {
      const busy = tryAcquireDirLockSync(packLock, { staleMs: 30_000 });
      const r = forceApply(inst);
      const out = r.stdout + r.stderr;
      if (r.status !== 0 && /template pack is being installed or removed/.test(out) && !/No system file was updated/.test(out) && out.includes('templates.lock.lock') && state(inst) === before && existsSync(packLock)) {
        pass('an update refuses to run while a template pack is being installed, and leaves the checkout as it was (#5951)');
      } else {
        fail(`an update ran during a template pack install (status ${r.status}) ${tail(r)}`);
      }
      busy.release();
      reset(inst);
    }

    // A lock that cannot be read could be hiding pack files, so the update stops.
    writeFileSync(join(inst, 'templates.lock'), '{ not json');
    const r = forceApply(inst);
    if (r.status !== 0 && /templates\.lock .*Refusing to update/.test(r.stdout + r.stderr) && state(inst) === before) {
      pass('an unreadable templates.lock stops the update, and the checkout is left as it was (#5951)');
    } else {
      fail(`an unreadable templates.lock did not stop the update cleanly (status ${r.status}) ${tail(r)}`);
    }
    rmSync(join(inst, 'templates.lock'), { force: true });
    if (existsSync(packLock)) fail('a refused update left the template install lock behind (#5951)');
    else pass('a refused update releases the template install lock (#5951)');
    reset(inst);

    // A release that ships a FILE where the pack has its folder: checking it out
    // would delete the folder, so the update stops first.
    git(work, 'checkout', '-q', '--detach', installedSha);
    writeFileSync(join(work, 'VERSION'), `${next}\n`);
    git(work, 'rm', '-q', '-r', PACK_DIR);
    writeFileSync(join(work, PACK_DIR), 'a file\n');
    git(work, 'add', '-f', 'VERSION', PACK_DIR);
    git(work, 'commit', '-q', '-m', `release ${next}`);
    git(work, 'push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
    mkdirSync(join(inst, PACK_DIR), { recursive: true });
    writeFileSync(join(inst, PACK_FILE), mine);
    writeFileSync(join(inst, 'templates.lock'), lock('.'));
    const clash = forceApply(inst);
    if (clash.status !== 0 && /Cannot check out templates\/.*as a file/.test(clash.stdout + clash.stderr)
      && existsSync(join(inst, PACK_FILE)) && readFileSync(join(inst, PACK_FILE), 'utf-8') === mine && state(inst) === before) {
      pass('a release that ships a file in place of an installed pack folder is refused, even with --force (#5951)');
    } else {
      fail(`a release file replaced an installed pack folder (status ${clash.status}, kept: ${existsSync(join(inst, PACK_FILE))}) ${tail(clash)}`);
    }
    rmSync(join(inst, PACK_DIR), { recursive: true, force: true });

    // The pack folder moved elsewhere and linked back. The release writes another
    // file into it, for which git would replace the link with a real folder.
    if (process.platform !== 'win32') {
      publish(next);
      const moved = join(base, 'moved-pack');
      mkdirSync(moved);
      writeFileSync(join(moved, 'cv-template.e2e.html'), mine);
      symlinkSync(moved, join(inst, PACK_DIR));
      const linked = forceApply(inst);
      if (linked.status !== 0 && /Cannot check out .*symlinked folder/.test(linked.stdout + linked.stderr) && !/remove the pack/.test(linked.stdout + linked.stderr)
        && lstatSync(join(inst, PACK_DIR)).isSymbolicLink() && readFileSync(join(inst, PACK_FILE), 'utf-8') === mine && versionOf(inst) === installedVersion) {
        pass('a release that writes into a symlinked pack folder is refused, and the link stays (#5951)');
      } else {
        fail(`a symlinked pack folder was replaced (status ${linked.status}) ${tail(linked)}`);
      }
      rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
    }
    rmSync(join(inst, 'templates.lock'), { force: true });
    reset(inst);
  }

  // ── #1998: a target path that did not materialize fails the update ───────
  {
    publish(next, { addFile: true });
    const r = apply(inst, { CO_TEST_DROP_FILE: NEW_SYSTEM_FILE });
    const out = r.stdout + r.stderr;
    const dropped = existsSync(mockLog) && readFileSync(mockLog, 'utf-8').includes(`dropped ${NEW_SYSTEM_FILE}`);
    if (dropped && r.status === 1 && out.includes(`Update incomplete: v${installedVersion} → v${next}`)
      && out.includes('  modes/pdf/') && !out.includes('Update complete')) {
      pass('a target path that did not materialize exits 1 with "Update incomplete", not "Update complete" (#1998)');
    } else {
      fail(`an unmaterialized target path did not fail the update (dropped: ${dropped}, status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
  }

  // ── The writes apply() makes before `npm install` work without js-yaml ───
  // The fixture has no node_modules, like an install whose packages are missing
  // or older than the target needs. Both writes load their rename helper lazily,
  // and a helper that reaches js-yaml fails there.
  {
    // An ESM import, as the updater does: require.resolve() also reads NODE_PATH.
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('js-yaml')"], { cwd: inst, env, encoding: 'utf-8' });
    if (!/ERR_MODULE_NOT_FOUND/.test(probe.stderr)) fail(`the fixture can import js-yaml, so the next two checks prove nothing ${tail(probe)}`);

    const IGNORE_RULE = '/e2e-guards-ignored/';
    publish(next, { ignoreRule: IGNORE_RULE });
    const r = apply(inst);
    if (r.status === 0 && !/Could not reconcile \.gitignore/.test(r.stdout + r.stderr)
      && readFileSync(join(inst, '.gitignore'), 'utf-8').split(/\r?\n/).includes(IGNORE_RULE)) {
      pass('a new upstream .gitignore rule is appended when js-yaml is not installed');
    } else {
      fail(`the new .gitignore rule was not appended without js-yaml (status ${r.status}) ${`${r.stdout}${r.stderr}`.match(/Could not reconcile.*/)?.[0] ?? tail(r)}`);
    }
    reset(inst);
  }
  {
    // The local edit is at the top and the fixture release edits the end, so
    // the overlay merges cleanly. helpers.mjs pins CAREER_OPS_ROOT to a sandbox;
    // cleared here, the overlay list is read from the installation.
    publish(next);
    const overlayList = join(inst, 'config/system-overlay.txt');
    const LOCAL_LINE = '<!-- this install\'s overlay -->';
    writeFileSync(overlayList, `${SYSTEM_FILE}\n`);
    writeFileSync(join(inst, SYSTEM_FILE), `${LOCAL_LINE}\n${readFileSync(join(inst, SYSTEM_FILE), 'utf-8')}`);
    const r = apply(inst, { CAREER_OPS_ROOT: '' });
    const merged = readFileSync(join(inst, SYSTEM_FILE), 'utf-8');
    if (r.status === 0 && versionOf(inst) === next
      && merged.startsWith(LOCAL_LINE) && merged.includes(`<!-- fixture release ${next} -->`)) {
      pass('a declared overlay is merged when js-yaml is not installed');
    } else {
      fail(`the overlay merge failed without js-yaml (status ${r.status}) ${`${r.stdout}${r.stderr}`.match(/Update stopped while writing.*/)?.[0] ?? tail(r)}`);
    }
    rmSync(overlayList, { force: true });
    reset(inst);
  }

  // The preload, not a real curl or npm, answered the updater.
  {
    const calls = existsSync(mockLog) ? readFileSync(mockLog, 'utf-8') : '';
    if (/^curl .*\/git\/ref\/heads\/main$/m.test(calls) && /^exec npm install /m.test(calls)) pass('the updater\'s curl and npm calls were answered by the test preload');
    else fail(`the preload did not answer the updater's curl and npm calls: ${JSON.stringify(calls.slice(0, 300))}`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
