/**
 * The install and upstream the updater apply suites run `update-system.mjs
 * apply` against: updater-apply-e2e-guards.test.mjs,
 * updater-apply-e2e-pack-files.test.mjs and updater-apply-e2e-pack-lock.test.mjs.
 * Every apply is slow on Windows, so the cases are split over three files, each
 * with its own time limit.
 *
 * The installation is a copy of this tree, the upstream is a local bare
 * repository reached through url.<base>.insteadOf, and a preload answers curl
 * and npm from inside the updater process, so no network is used on any platform.
 */
import { execFileSync, spawnSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { ROOT, sealProcessGitEnv } from '../helpers.mjs';

const CANON = 'https://github.com/career-ops-hq/career-ops.git';

/**
 * Build the installation and its upstream under `base`, and the functions that
 * publish a release, run the updater and put the installation back.
 *
 * @param {string} base - An empty directory. The caller removes it.
 */
export function updaterApplyFixture(base) {
  // Before anything reads process.env: an inherited GIT_DIR or GIT_INDEX_FILE
  // would point the fixture's git runs, and the updater's, at another repository.
  sealProcessGitEnv();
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

  return {
    git, tail, inst, installedSha, installedVersion, maj, min, work,
    SYSTEM_FILE, NEW_SYSTEM_FILE, DIR_SYSTEM_FILE, USER_NOTE, PACK_DIR, RETIRED_PACK_FILE,
    bare, publish, reset, mockLog, refShaFile, env,
    run, apply, versionOf, state, before, next,
  };
}

/**
 * Publish a release that ships a file an installed template pack also holds and
 * drops another (#5951), for the two pack suites.
 *
 * @param {ReturnType<typeof updaterApplyFixture>} fixture
 */
export function publishPackRelease({ git, work, bare, inst, installedSha, next, run, PACK_DIR, RETIRED_PACK_FILE }) {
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

  // The suite pins CAREER_OPS_ROOT at a sandbox, so each run names its data root.
  const packLock = join(inst, 'templates.lock.lock');
  const forceApply = (root) => run(inst, ['apply', '--force', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CO_TEST_PACK_LOCK: packLock });
  return { PACK_FILE, mine, lock, target, packLock, forceApply };
}
