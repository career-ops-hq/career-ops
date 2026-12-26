/**
 * tests/helpers/web-update-fixture.mjs — the disposable install, upstream and
 * stand-ins the opt-in web/ update tests share (#3269).
 *
 * fixtureBase() makes a temp directory, a hermetic git environment and the
 * disk-versus-tree comparison. createUpstreamFixture() adds the installation
 * under test: a copy of this tree (committed or not, so the change under test is
 * what runs) with a small web/ of its own, a local bare upstream the canonical
 * GitHub URL is rewritten to, one release and one later main commit that change
 * web/, and a preload that answers `curl` from the bare repository, stands in for
 * `npm` (writes node_modules/ and .next/BUILD_ID, fails, or kills the updater
 * mid-step) and for the service managers (recorded, answered from a state file).
 * Nothing here reaches the network or a real service manager.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync, existsSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { spawnSync, execFileSync } from 'child_process';
import { ownRootEnv } from '../helpers.mjs';

/** XML-escapes a path for a plist, as web/src/lib/web-service.mjs does. */
const xmlEscape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * @param {string} prefix - temp directory prefix.
 */
export function fixtureBase(prefix) {
  const CANON = 'https://github.com/career-ops-hq/career-ops.git';
  const base = mkdtempSync(join(tmpdir(), prefix));
  const home = join(base, 'home');
  mkdirSync(home);
  // No background maintenance: the commit that sets the installation up makes git
  // repack it, and a clone of it that runs meanwhile can fail. In the config file,
  // since some tests set GIT_CONFIG_COUNT pairs of their own.
  const gitConfig = join(base, 'gitconfig');
  writeFileSync(gitConfig, '[maintenance]\n\tauto = false\n');

  const gitEnv = {
    ...ownRootEnv(),
    // A shell's own overrides would move the data root, the profile or the
    // scheduled-jobs store out of the fixture.
    CAREER_OPS_PROFILE: '',
    CAREER_OPS_SCHEDULED_JOBS_PATH: '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
  };
  delete gitEnv.GIT_CONFIG_PARAMETERS;
  delete gitEnv.GIT_CONFIG;
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete gitEnv[key];
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const read = (path) => (existsSync(path) ? readFileSync(path, 'utf-8') : null);
  const tail = (r) => `(status ${r.status}${r.signal ? `, ${r.signal}` : ''}) ${`${r.stdout || ''}\n${r.stderr || ''}`.slice(-900)}`;

  // What on disk under web/ differs from the web/ tree `tree`, read through a
  // throwaway index holding just that tree: changed or missing tracked files, and
  // files the tree does not have (ignored ones excluded).
  const diskVsTree = (repo, tree) => {
    const indexEnv = { ...gitEnv, GIT_INDEX_FILE: join(base, `cmp-index-${process.pid}`) };
    const g = (...args) => execFileSync('git', args, { cwd: repo, env: indexEnv, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
      g('read-tree', '--empty');
      g('read-tree', '--prefix=web/', tree);
      g('update-index', '-q', '--refresh');
    } catch { /* a refresh that reports changes still leaves the index usable */ }
    const changed = g('diff-files', '--name-only', '--', 'web/').split('\n').filter(Boolean);
    const extra = g('ls-files', '--others', '--exclude-standard', '--', 'web/').split('\n').filter(Boolean);
    rmSync(indexEnv.GIT_INDEX_FILE, { force: true });
    return { changed, extra };
  };

  return { base, home, gitEnv, git, sha256, read, tail, diskVsTree, CANON };
}

/**
 * @param {ReturnType<typeof fixtureBase>} fb
 */
export function createUpstreamFixture(fb) {
  const { base, home, gitEnv, git, sha256, read, diskVsTree, CANON } = fb;
  const inst = join(base, 'inst');
  mkdirSync(inst);
  // This tree's files, without web/ (the fixture's web/ is small and its own):
  // the tracked ones as they are on disk, so an uncommitted edit under test is
  // what runs, and untracked sources only where the updater can load them
  // (.mjs/.cjs/.js/.json). Listed with the hermetic git environment, so a
  // GIT_DIR or GIT_INDEX_FILE in the caller's shell does not change the list,
  // and stray files (notes, logs, local configs) stay out of the copy.
  const listed = (...flags) => execFileSync('git', ['ls-files', '-z', ...flags], { cwd: ROOT, env: gitEnv, maxBuffer: 64 << 20 })
    .toString().split('\0').filter((f) => f && !f.startsWith('web/'));
  const files = [...new Set([...listed('--cached'), ...listed('--others', '--exclude-standard').filter((f) => /\.(mjs|cjs|js|json)$/.test(f))])];
  for (const f of files) {
    const src = join(ROOT, f);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(join(inst, f)), { recursive: true });
    cpSync(src, join(inst, f));
  }
  const webFile = (dir, rel, text) => {
    mkdirSync(dirname(join(dir, 'web', rel)), { recursive: true });
    writeFileSync(join(dir, 'web', rel), text);
  };
  const writeWeb = (dir, version) => {
    webFile(dir, 'package.json', `${JSON.stringify({ name: 'career-ops-web', version, private: true, scripts: { build: 'next build' } }, null, 2)}\n`);
    webFile(dir, 'package-lock.json', `${JSON.stringify({ name: 'career-ops-web', version, lockfileVersion: 3 }, null, 2)}\n`);
    webFile(dir, 'src/app/page.tsx', `export default () => 'web ${version}';\n`);
  };
  mkdirSync(join(inst, 'web', 'src', 'lib'), { recursive: true });
  cpSync(join(ROOT, 'web', '.gitignore'), join(inst, 'web', '.gitignore'));
  // The real prepare module, so apply goes through the dashboard service's own
  // install and build steps and writes the stamps it reads.
  cpSync(join(ROOT, 'web', 'src', 'lib', 'web-service-prepare.mjs'), join(inst, 'web', 'src', 'lib', 'web-service-prepare.mjs'));
  writeWeb(inst, '0.1.0');
  webFile(inst, 'src/old-only.ts', 'export const gone = true;\n');
  webFile(inst, 'src/rename-me.ts', 'export const moved = "same content";\n');
  git(inst, 'init', '-q', '-b', 'main');
  git(inst, 'add', '-A');
  git(inst, 'commit', '-q', '-m', 'installed');
  const installedSha = git(inst, 'rev-parse', 'HEAD');
  const installedWeb = git(inst, 'rev-parse', 'HEAD:web');
  const installedVersion = readFileSync(join(inst, 'VERSION'), 'utf-8').trim().split(/\s+/)[0];
  const [maj, min] = installedVersion.split('.');

  const bare = join(base, 'upstream.git');
  git(base, 'clone', '-q', '--bare', inst, bare);
  const work = join(base, 'work');
  git(base, 'clone', '-q', bare, work);
  const tagFile = join(base, 'latest-tag');

  // Release 1: a core change, and web/ 0.2.0 with a changed, an added, a deleted
  // and a renamed file.
  const v1 = `${maj}.${Number(min) + 1}.0`;
  writeFileSync(join(work, 'VERSION'), `${v1}\n`);
  writeFileSync(join(work, 'modes', 'update.md'), `${readFileSync(join(work, 'modes', 'update.md'), 'utf-8')}\n<!-- fixture release ${v1} -->\n`);
  writeWeb(work, '0.2.0');
  webFile(work, 'src/new-file.ts', 'export const added = 2;\n');
  git(work, 'rm', '-q', 'web/src/old-only.ts');
  git(work, 'mv', 'web/src/rename-me.ts', 'web/src/renamed.ts');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', `release ${v1}`);
  git(work, 'tag', '-a', `career-ops-v${v1}`, '-m', v1);
  const releaseSha = git(work, 'rev-parse', 'HEAD');
  const releaseWeb = git(work, 'rev-parse', 'HEAD:web');
  // After the release, main moves on: web/ 0.3.0 only.
  writeWeb(work, '0.3.0');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'web 0.3.0 on main');
  const mainWeb = git(work, 'rev-parse', 'HEAD:web');
  git(work, 'push', '-q', 'origin', 'main', '--tags');
  writeFileSync(tagFile, `career-ops-v${v1}`);

  const mockLog = join(base, 'mock-calls.log');
  const svcState = join(base, 'service-state');
  const preload = join(base, 'mock-child-process.cjs');
  writeFileSync(preload, `
  const cp = require('child_process');
  const fs = require('fs');
  const path = require('path');
  const env = process.env;
  const log = (entry) => fs.appendFileSync(env.CO_TEST_MOCK_LOG, JSON.stringify(entry) + '\\n');
  const realExecFile = cp.execFile;
  const realExecSync = cp.execSync;
  const realSpawnSync = cp.spawnSync;
  const realExecFileSync = cp.execFileSync;
  const RAW = 'https://raw.githubusercontent.com/career-ops-hq/career-ops/';
  cp.execFile = function (file, args, opts, cb) {
    if (file !== 'curl') return realExecFile.apply(this, arguments);
    const done = typeof opts === 'function' ? opts : cb;
    const url = String((args || []).slice(-1)[0]);
    log({ k: 'curl', url });
    let out = null;
    if (url.includes('releases/latest')) out = JSON.stringify({ tag_name: fs.readFileSync(env.CO_TEST_TAG_FILE, 'utf-8').trim() });
    else if (url.startsWith(RAW)) {
      const rest = url.slice(RAW.length);
      const prefix = ['refs/tags/', 'refs/heads/'].find((p) => rest.startsWith(p)) || '';
      const cut = rest.indexOf('/', prefix.length);
      try {
        out = cut > 0 ? realExecFileSync('git', ['--git-dir', env.CO_TEST_BARE, 'show', rest.slice(0, cut) + ':' + rest.slice(cut + 1)], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }) : null;
      } catch { out = null; }
    }
    if (out === null) setImmediate(() => done(Object.assign(new Error('curl failed'), { code: 22 }), '', ''));
    else setImmediate(() => done(null, out, ''));
    return { kill() {}, on() {} };
  };
  cp.execSync = function (command) {
    if (/^(npm install|npx playwright install)\\b/.test(String(command))) {
      log({ k: 'exec', command: String(command) });
      // The core's npm install failing (a registry error), when a test asks.
      if (env.CO_TEST_CORE_NPM_FAIL && /^npm install\\b/.test(String(command))) {
        throw Object.assign(new Error('Command failed: npm install'), { status: 1, stderr: 'npm error code E404\\n' });
      }
      return Buffer.alloc(0);
    }
    return realExecSync.apply(this, arguments);
  };
  const result = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, signal: null, pid: 0, output: [null, stdout, stderr] });
  const state = () => { try { return fs.readFileSync(env.CO_TEST_SVC_STATE, 'utf-8').trim(); } catch { return ''; } };
  const setState = (s) => fs.writeFileSync(env.CO_TEST_SVC_STATE, s);
  cp.spawnSync = function (command, args = [], opts = {}) {
    const cli = /npm-cli\\.js$/.test(String(args[0] || ''));
    const npm = command === 'npm' || command === 'npm.cmd' || cli;
    const managers = ['launchctl', 'systemctl', 'schtasks'];
    // This user's real crontab (a scan job installed on this machine) must not
    // reach the fixture: it has none unless the test sets one.
    if (command === 'crontab') return env.CO_TEST_CRONTAB ? result(0, env.CO_TEST_CRONTAB) : result(1, '', 'no crontab for fixture');
    // Task Scheduler queries go through PowerShell: the dashboard task answers
    // from the state file (its state, then the web/ it runs in), and no
    // scheduled-scan task is installed. A real task on this machine never answers.
    if (command === 'powershell.exe') {
      const script = String(args[args.length - 1] || '');
      if (script.includes("'career-ops web'")) {
        return state() ? result(0, (state() === 'running' ? '4' : '3') + '\\r\\n' + env.CO_TEST_WEB_DIR + '\\r\\n') : result(0, 'none\\r\\n');
      }
      return result(0, 'none\\r\\n');
    }
    if (!npm && !managers.includes(command)) return realSpawnSync.apply(this, arguments);
    const argv = cli ? args.slice(1) : args;
    log({ k: npm ? 'npm' : command, args: argv, cwd: opts.cwd || '' });
    if (npm) {
      const step = argv[0] === 'ci' ? 'ci' : 'build';
      if (env.CO_TEST_NPM_KILL === step) process.kill(process.pid, 'SIGKILL');
      if (env.CO_TEST_NPM_FAIL === step) return result(1);
      // A file of the checkout edited while the build runs (the user at work).
      if (env.CO_TEST_NPM_TOUCH && step === 'build') fs.appendFileSync(path.join(opts.cwd, '..', env.CO_TEST_NPM_TOUCH), 'edited during the build\\n');
      // A file of the checkout whose mode changes while the build runs (a
      // mode-only edit): made executable, or given CO_TEST_NPM_CHMOD_MODE (octal).
      if (env.CO_TEST_NPM_CHMOD && step === 'build') fs.chmodSync(path.join(opts.cwd, '..', env.CO_TEST_NPM_CHMOD), env.CO_TEST_NPM_CHMOD_MODE ? parseInt(env.CO_TEST_NPM_CHMOD_MODE, 8) : 0o755);
      // A directory of the checkout moved out of it while the build runs, with
      // a symlink to where it went left in its place.
      if (env.CO_TEST_NPM_SYMLINK_DIR && step === 'build') {
        const moved = path.join(opts.cwd, '..', env.CO_TEST_NPM_SYMLINK_DIR);
        fs.renameSync(moved, env.CO_TEST_NPM_SYMLINK_TO);
        fs.symlinkSync(env.CO_TEST_NPM_SYMLINK_TO, moved, 'dir');
      }
      const version = JSON.parse(fs.readFileSync(path.join(opts.cwd, 'package.json'), 'utf-8')).version;
      const dir = path.join(opts.cwd, step === 'ci' ? 'node_modules' : '.next');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, step === 'ci' ? '.installed' : 'BUILD_ID'), version);
      return result(0);
    }
    const verb = command === 'schtasks' ? argv[0] : command === 'systemctl' ? argv[1] : argv[0];
    // The user manager reports the unit it has loaded: the fixture's unit
    // file, when the test installed one.
    if (command === 'systemctl' && verb === 'show') {
      const unit = path.join(process.env.XDG_CONFIG_HOME || '', 'systemd', 'user', 'career-ops-web.service');
      let text = '';
      try { text = fs.readFileSync(unit, 'utf-8'); } catch { return result(0, 'LoadState=not-found\\nFragmentPath=\\nWorkingDirectory=\\n'); }
      const dir = (/^WorkingDirectory=-?(.*)$/m.exec(text) || [])[1] || '';
      return result(0, 'LoadState=loaded\\nFragmentPath=' + unit + '\\nWorkingDirectory=' + dir.trim().replace(/%%/g, '%') + '\\n');
    }
    // launchd has no scheduled-scan job loaded: only the dashboard job answers from the state file.
    if (command === 'launchctl' && verb === 'print' && String(argv[1] || '').endsWith('/io.career-ops.scheduled-scan')) return result(113, '', 'Could not find service');
    if (['print', 'is-active', '/Query'].includes(verb)) {
      if (command === 'schtasks') return state() ? result(0, 'Status: ' + (state() === 'running' ? 'Running' : 'Ready') + '\\n') : result(1, '', 'ERROR: not found');
      if (command === 'systemctl') return state() === 'running' ? result(0, 'active\\n') : result(3, 'inactive\\n');
      if (state() !== 'running') return result(113, '', 'Could not find service');
      // launchd reports the job as it loaded it, its folder included: the one
      // the fixture's plist names. That line is how the updater knows whose
      // dashboard the loaded job is.
      let dir = '';
      try {
        dir = (/<key>WorkingDirectory<\\/key>\\s*<string>([^<]*)<\\/string>/.exec(fs.readFileSync(path.join(process.env.HOME || '', 'Library', 'LaunchAgents', 'io.career-ops.web.plist'), 'utf-8')) || [])[1] || '';
      } catch { /* no plist: launchd names no folder */ }
      dir = dir.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      return result(0, '\\tstate = running\\n' + (dir ? '\\tworking directory = ' + dir + '\\n' : ''));
    }
    if (['bootout', 'stop', '/End'].includes(verb)) {
      // A commit of the user's own made while the dashboard is stopping.
      if (env.CO_TEST_STOP_COMMIT) {
        const repo = path.join(env.CO_TEST_WEB_DIR, '..');
        fs.writeFileSync(path.join(repo, env.CO_TEST_STOP_COMMIT), 'mine\\n');
        realExecFileSync('git', ['add', '--', env.CO_TEST_STOP_COMMIT], { cwd: repo, stdio: 'ignore' });
        realExecFileSync('git', ['commit', '-q', '-m', 'my commit during the update', '--', env.CO_TEST_STOP_COMMIT], { cwd: repo, stdio: 'ignore' });
      }
      setState('stopped');
      return result(0);
    }
    if (['bootstrap', 'start', '/Run'].includes(verb)) {
      if (env.CO_TEST_SVC_START_FAIL) return result(5, '', 'Bootstrap failed: 5: Input/output error');
      // The updater killed as it starts the dashboard again: web/ is committed
      // and its journal settled, and nothing after the web/ step has run.
      if (env.CO_TEST_SVC_START_KILL) process.kill(process.pid, 'SIGKILL');
      setState('running');
      return result(0);
    }
    return result(0);
  };
  `);

  const env = {
    ...gitEnv,
    CO_TEST_MOCK_LOG: mockLog,
    CO_TEST_TAG_FILE: tagFile,
    CO_TEST_BARE: bare,
    CO_TEST_SVC_STATE: svcState,
    CO_TEST_WEB_DIR: join(inst, 'web'),
    CAREER_OPS_WEB_LOCK_WAIT_MS: '300',
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(preload.replace(/\\/g, '/'))}`.trim(),
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_1: `url.${bare}.insteadOf`,
    GIT_CONFIG_VALUE_1: CANON,
  };
  const cli = (args, extra = {}, cwd = inst) => spawnSync(process.execPath, ['update-system.mjs', ...args], {
    cwd, env: { ...env, ...extra }, encoding: 'utf-8', timeout: 240_000,
  });
  const calls = () => (read(mockLog) || '').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const npmCalls = () => calls().filter((c) => c.k === 'npm').map((c) => c.args.join(' '));
  const serviceCalls = () => calls().filter((c) => ['launchctl', 'systemctl', 'schtasks'].includes(c.k));
  const managerVerb = (c) => (['launchctl', 'systemctl', 'schtasks'].includes(c.k) ? (c.k === 'systemctl' ? c.args[1] : c.args[0]) : '');
  const isStop = (c) => ['bootout', 'stop', '/End'].includes(managerVerb(c));
  const isStart = (c) => ['bootstrap', 'start', '/Run'].includes(managerVerb(c));
  const head = () => git(inst, 'rev-parse', 'HEAD');
  const webAt = (rev = 'HEAD') => {
    try { return git(inst, 'rev-parse', '--verify', '--quiet', `${rev}:web`); } catch { return ''; }
  };
  // web/ on disk holds exactly `tree`, plus only the untracked files the test put there.
  const diskIs = (tree, untrackedAllowed = ['web/notes.md']) => {
    const { changed, extra } = diskVsTree(inst, tree);
    return changed.length === 0 && extra.every((f) => untrackedAllowed.includes(f));
  };
  const subjects = (range) => git(inst, 'log', '--format=%s', range).split('\n').filter(Boolean);
  const journalDir = () => join(inst, '.git', 'career-ops', 'web-update');
  const journalExists = () => existsSync(join(journalDir(), 'journal.json'));
  const runDirs = () => (existsSync(journalDir()) ? readdirSync(journalDir()).filter((d) => d.startsWith('run-')) : []);

  // The service definition the platform's manager would have, so the updater
  // finds the dashboard service installed.
  const serviceDefinition = () => {
    if (process.platform === 'darwin') return join(home, 'Library', 'LaunchAgents', 'io.career-ops.web.plist');
    if (process.platform === 'linux') return join(home, '.config', 'systemd', 'user', 'career-ops-web.service');
    return '';
  };
  // workDir: the web/ the definition runs in, this checkout's unless a test
  // installs another checkout's dashboard.
  const installService = (running, workDir = join(inst, 'web')) => {
    const def = serviceDefinition();
    if (def) {
      mkdirSync(dirname(def), { recursive: true });
      writeFileSync(def, process.platform === 'darwin'
        ? `<plist><dict><key>Label</key><string>io.career-ops.web</string><key>WorkingDirectory</key><string>${xmlEscape(workDir)}</string></dict></plist>\n`
        : `[Service]\nWorkingDirectory=${workDir}\nExecStart=node scripts/start.mjs\n`);
    }
    writeFileSync(svcState, running ? 'running' : 'stopped');
  };
  const serviceSupported = ['darwin', 'linux', 'win32'].includes(process.platform);

  // User-layer files, with their hashes: no web/ outcome may touch them.
  const userFiles = ['cv.md', 'config/profile.yml', 'data/applications.md', 'reports/001-acme-2026-01-01.md', 'web/.env.local'];
  const seedUserLayer = () => {
    for (const f of userFiles.slice(0, 4)) {
      mkdirSync(dirname(join(inst, f)), { recursive: true });
      writeFileSync(join(inst, f), `user content of ${f}\n`);
    }
  };
  const userHashes = () => Object.fromEntries(userFiles.filter((f) => existsSync(join(inst, f))).map((f) => [f, sha256(join(inst, f))]));

  // An install as it is in use: built with its own dependencies, a local env file
  // (ignored), a note (untracked), and the user layer.
  const seedInUse = () => {
    mkdirSync(join(inst, 'web', 'node_modules'), { recursive: true });
    writeFileSync(join(inst, 'web', 'node_modules', '.installed'), '0.1.0');
    mkdirSync(join(inst, 'web', '.next'), { recursive: true });
    writeFileSync(join(inst, 'web', '.next', 'BUILD_ID'), '0.1.0');
    writeFileSync(join(inst, 'web', '.env.local'), 'CAREER_OPS_FIXTURE_SECRET=keep-me\n');
    writeFileSync(join(inst, 'web', 'notes.md'), 'my own notes\n');
    seedUserLayer();
  };
  const reset = () => {
    git(inst, 'reset', '-q', '--hard', installedSha);
    git(inst, 'clean', '-q', '-ffdx', '--', 'web');
    for (const b of git(inst, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n').filter(Boolean)) git(inst, 'branch', '-D', b);
    for (const r of git(inst, 'for-each-ref', '--format=%(refname)', 'refs/career-ops', 'refs/backup-pre-update-target', 'refs/backup-pre-update-wip').split('\n').filter(Boolean)) git(inst, 'update-ref', '-d', r);
    rmSync(join(inst, '.git', 'career-ops'), { recursive: true, force: true });
    rmSync(join(inst, '.update-lock'), { force: true });
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home);
    rmSync(svcState, { force: true });
    writeFileSync(mockLog, '');
    seedInUse();
  };

  const releaseCommitted = (before) => {
    const own = subjects(`${before}..HEAD`);
    return own.some((s) => s.startsWith(`chore: auto-update system files to v${v1}`) && !s.includes('web/'));
  };


  return {
    inst, bare, work, v1, installedSha, installedWeb, releaseSha, releaseWeb, mainWeb, mockLog, svcState, env,
    cli, calls, npmCalls, serviceCalls, isStop, isStart, head, webAt, diskIs, subjects, journalDir, journalExists, runDirs,
    installService, serviceSupported, userHashes, reset, releaseCommitted, webFile,
  };
}
