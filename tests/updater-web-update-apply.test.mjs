#!/usr/bin/env node
/**
 * updater-web-update-apply.test.mjs — the opt-in web/ update through the CLI
 * (#3269): what `check` reports, that a missing --confirm or a plain apply never
 * touches web/, that `apply --include-web --confirm` replaces web/ as one unit
 * (added, deleted and renamed files; local untracked and ignored files kept;
 * install and build fresh; the dashboard service stopped and started), that
 * `rollback --include-web --confirm` restores the backup's web/, that local
 * modifications defer the update, and the main channel.
 *
 * The fixture (tests/helpers/web-update-fixture.mjs) is a disposable copy of
 * this tree with a local bare upstream and stand-ins for curl, npm and the
 * service managers; real git and a real filesystem throughout.
 */
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, chmodSync, realpathSync, renameSync } from 'fs';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
import { execFileSync, spawnSync } from 'child_process';
import { pass, fail, warn } from './helpers.mjs';
import { ROOT, fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

const fb = fixtureBase('co-web-apply-');
const { base, git, sha256, read, tail } = fb;

console.log('\n🧪 web/ update: check, apply --include-web, rollback --include-web, local changes, channels');

try {
  const fx = createUpstreamFixture(fb);
  const {
    inst, v1, installedSha, installedWeb, releaseWeb, mainWeb, svcState, mockLog,
    cli, calls, npmCalls, serviceCalls, isStop, isStart, head, webAt, diskIs, subjects, journalDir, journalExists, runDirs,
    installService, serviceSupported, userHashes, reset, releaseCommitted, webFile,
  } = fx;
  const webLib = await import(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href);
  reset();

  // check: JSON and the stale notice.
  {
    const r = cli(['check']);
    let json = null;
    try { json = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
    if (r.status === 0 && json?.web?.status === 'stale' && json.web.local === '0.1.0' && json.web.remote === '0.2.0'
      && /apply --include-web --confirm/.test(r.stderr) && head() === installedSha) {
      pass('check: one JSON line with web stale 0.1.0 → 0.2.0, and the stderr notice names the opt-in command');
    } else fail(`check before the update ${tail(r)}`);
  }

  // Missing confirmation: nothing at all happens.
  {
    const r = cli(['apply', '--include-web']);
    const backups = git(inst, 'branch', '--list', 'backup-pre-update-*');
    if (r.status !== 0 && /apply --include-web --confirm/.test(r.stderr + r.stdout) && head() === installedSha
      && diskIs(installedWeb) && backups === '' && npmCalls().length === 0) {
      pass('apply --include-web without --confirm is refused before any backup, fetch or change');
    } else fail(`unconfirmed --include-web ${tail(r)}`);
  }

  // A plain apply, with the env twin set by hand: web/ is not touched.
  {
    if (serviceSupported) installService(true);
    const hashes = userHashes();
    const r = cli(['apply', '--confirm'], { CAREER_OPS_UPDATE_WEB_REQUEST: '1' });
    const version = readFileSync(join(inst, 'VERSION'), 'utf-8').trim();
    if (r.status === 0 && version === v1 && webAt() === installedWeb && diskIs(installedWeb)
      && read(join(inst, 'web', 'node_modules', '.installed')) === '0.1.0' && read(join(inst, 'web', '.next', 'BUILD_ID')) === '0.1.0'
      && npmCalls().length === 0 && !serviceCalls().some((c) => isStop(c) || isStart(c))
      && JSON.stringify(userHashes()) === JSON.stringify(hashes)) {
      pass('plain apply updates the core and leaves web/ byte-for-byte as it was (an env var cannot request the web/ update)');
    } else fail(`plain apply ${tail(r)}`);
    if (/web\/ was not updated: it is at web 0\.1\.0, and the target ships web 0\.2\.0/.test(r.stdout) && /apply --include-web --confirm/.test(r.stdout)) {
      pass('plain apply says web/ was left behind and how to update it');
    } else fail(`plain apply notice ${tail(r)}`);
  }

  // Core current, web/ stale: the opt-in updates only web/, in one commit.
  {
    const before = head();
    const hashes = userHashes();
    writeFileSync(mockLog, '');
    const r = cli(['apply', '--include-web', '--confirm']);
    const own = subjects(`${before}..HEAD`);
    if (r.status === 0 && webAt() === releaseWeb && diskIs(releaseWeb) && own.length === 1 && /web\/ 0\.1\.0 -> 0\.2\.0/.test(own[0])
      && git(inst, 'rev-parse', 'HEAD^') === before) {
      pass('core current, web/ stale: web/ becomes the release\'s tree in one commit on top of the core');
    } else fail(`opt-in on a current core ${tail(r)} ${JSON.stringify(own)}`);
    const web = (rel) => join(inst, 'web', rel);
    if (existsSync(web('src/new-file.ts')) && existsSync(web('src/renamed.ts')) && !existsSync(web('src/old-only.ts')) && !existsSync(web('src/rename-me.ts'))) {
      pass('added, deleted and renamed upstream files are all in their new state');
    } else fail('web/ file set after the update is not the release\'s');
    if (read(web('.env.local')) === 'CAREER_OPS_FIXTURE_SECRET=keep-me\n' && read(web('notes.md')) === 'my own notes\n'
      && JSON.stringify(userHashes()) === JSON.stringify(hashes)) {
      pass('ignored (.env.local) and untracked (notes.md) files under web/ are kept; the user layer is byte-identical');
    } else fail('a kept file under web/ or a user-layer file changed');
    if (read(web('node_modules/.installed')) === '0.2.0' && read(web('.next/BUILD_ID')) === '0.2.0'
      && existsSync(web('node_modules/.career-ops-service-install')) && existsSync(web('.next/.career-ops-service-build'))
      && JSON.stringify(npmCalls()) === JSON.stringify(['ci', 'run build'])) {
      pass('dependencies and build are fresh for the new tree, through the service\'s own prepare step (stamps written)');
    } else fail(`install/build after the update: ${JSON.stringify(npmCalls())}`);
    if (!journalExists() && runDirs().length === 0 && !existsSync(join(inst, '.update-lock'))) pass('no journal, run directory or lock is left behind');
    else fail(`left behind: journal ${journalExists()}, runs ${runDirs()}`);
    if (serviceSupported) {
      const seq = calls().filter((c) => c.k === 'npm' || isStop(c) || isStart(c)).map((c) => (c.k === 'npm' ? c.args[0] : isStop(c) ? 'stop' : 'start'));
      if (JSON.stringify(seq) === JSON.stringify(['stop', 'ci', 'run', 'start']) && read(svcState) === 'running') {
        pass(`the running dashboard service (${process.platform}) is stopped before the swap and started after the build`);
      } else fail(`service sequence ${JSON.stringify(seq)}, state ${read(svcState)}`);
    }
    // launchd is asked what the loaded scan job runs (`launchctl print`, a
    // read): that is the only call that may name it.
    const readOnly = (c) => (c.args || [])[0] === 'print';
    if (!calls().some((c) => !readOnly(c) && (JSON.stringify(c.args || []).includes('scheduled-scan') || JSON.stringify(c.args || []).includes('recurring scan')))) {
      pass('the scheduled-scan job is never installed, stopped or started');
    } else fail('a scheduled-scan service was touched');
    const c = cli(['check']);
    let json = null;
    try { json = JSON.parse(c.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
    if (c.status === 0 && json?.web?.status === 'current' && c.stderr.trim() === '') pass('check after the update: web current, nothing on stderr');
    else fail(`check after the update ${tail(c)}`);
  }

  // Rollback --include-web restores the backup's web/ (the plain rollback's
  // notice is checked directly in updater-web-component.test.mjs).
  {
    writeFileSync(mockLog, '');
    const before = head();
    const unconfirmed = cli(['rollback', '--include-web']);
    if (unconfirmed.status !== 0 && /requires explicit confirmation/.test(unconfirmed.stderr) && webAt() === releaseWeb) {
      pass('rollback --include-web without --confirm is refused and changes nothing');
    } else fail(`unconfirmed rollback --include-web ${tail(unconfirmed)}`);
    const r = cli(['rollback', '--include-web', '--confirm']);
    if (r.status === 0 && webAt() === installedWeb && diskIs(installedWeb) && read(join(inst, 'web', 'node_modules', '.installed')) === '0.1.0'
      && read(join(inst, 'web', '.env.local')) === 'CAREER_OPS_FIXTURE_SECRET=keep-me\n' && subjects(`${before}..HEAD`).some((s) => /restore web\/ 0\.2\.0 -> 0\.1\.0/.test(s))) {
      pass('rollback --include-web --confirm restores the backup\'s web/ as one unit, reinstalled and rebuilt, keeping local files');
    } else fail(`rollback --include-web ${tail(r)}`);
    // The --include-web run came after a plain apply to the same target (the
    // retry after an updater that predates the flag), and is linked to the
    // plain apply's backup: rollback goes back to that one, from before the
    // core update, and the files it restores on disk are that commit's.
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    const pickedSha = picked ? git(inst, 'rev-parse', `${picked}^{commit}`) : '';
    // Blob ids, so the comparison is byte for byte.
    const onDiskIs = (file) => git(inst, 'hash-object', '--', file) === git(inst, 'rev-parse', `${installedSha}:${file}`);
    if (pickedSha === installedSha && onDiskIs('VERSION') && onDiskIs('modes/update.md')) {
      pass('rollback after an --include-web retry of the same update: goes back to before the core update, not to the retry\'s backup');
    } else fail(`rollback target after a retry: backup ${picked} (${pickedSha}), VERSION restored ${onDiskIs('VERSION')}, modes/update.md restored ${onDiskIs('modes/update.md')} ${tail(r)}`);
  }

  // A commit of the user's between the two runs: the second is an update of its
  // own, not linked, and rollback restores its backup (the newest).
  {
    reset();
    const plain = cli(['apply', '--confirm']);
    writeFileSync(join(inst, 'my-notes.md'), 'mine\n');
    git(inst, 'add', 'my-notes.md');
    git(inst, 'commit', '-q', '-m', 'my notes');
    const between = head();
    const web = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (plain.status === 0 && web.status === 0 && !/continues the update backed up/.test(web.stdout) && r.status === 0
      && picked && git(inst, 'rev-parse', `${picked}^{commit}`) === between) {
      pass('a commit between two runs to the same target: the second is a rollback point of its own, and rollback restores it');
    } else fail(`independent second run: backup ${picked} ${tail(web)} ${tail(r)}`);
  }

  // The core's npm install fails after its commit (exit 3, run it again): the
  // commit is recorded before that exit, so the second run is linked, and
  // rollback goes back to before the first.
  {
    reset();
    const first = cli(['apply', '--confirm'], { CO_TEST_CORE_NPM_FAIL: '1' });
    const second = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 3 && second.status === 0 && /continues the update backed up in/.test(second.stdout) && r.status === 0
      && picked && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha) {
      pass('a core npm install that failed after the commit (exit 3), then run again: the second run is linked, and rollback goes back to before the first');
    } else fail(`retry after a failed core install: first ${first.status}, second ${second.status}, backup ${picked} ${tail(first)} ${tail(second)}`);
  }

  // A system file edited while rollback --include-web rebuilt web/: web/ is
  // restored, the core is left alone without --force.
  {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    const version = join(inst, 'VERSION');
    const r = cli(['rollback', '--include-web', '--confirm'], { CO_TEST_NPM_TOUCH: 'VERSION' });
    if (applied.status === 0 && r.status !== 0 && /appeared while web\/ was being restored: .*VERSION/.test(r.stderr) && webAt() === installedWeb
      && read(version).endsWith('edited during the build\n')) {
      pass('rollback --include-web: a system file edited during the web/ restore is not overwritten; web/ is restored, the core left as it is');
    } else fail(`edit during the web/ restore ${tail(r)}`);
  }

  // With --force, a file already edited (and saved) before the rollback and
  // edited again during the web/ step is saved again, so its newest contents
  // are kept as well as the earlier ones.
  {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    const version = join(inst, 'VERSION');
    writeFileSync(version, `${read(version)}local edit\n`);
    const r = cli(['rollback', '--include-web', '--confirm', '--force'], { CO_TEST_NPM_TOUCH: 'VERSION' });
    const rollbackDir = join(inst, '.git', 'career-ops', 'rollback');
    const saved = existsSync(rollbackDir) ? readdirSync(rollbackDir).map((d) => read(join(rollbackDir, d, 'VERSION'))) : [];
    if (applied.status === 0 && r.status === 0 && webAt() === installedWeb && saved.length === 2
      && saved.some((v) => v.endsWith('local edit\n')) && saved.some((v) => v.endsWith('local edit\nedited during the build\n'))
      && /changed during the web\/ restore/.test(r.stdout)) {
      pass('rollback --include-web --force: a file saved before the web/ step and edited again during it is saved again before it is overwritten');
    } else fail(`re-edit during the web/ restore ${JSON.stringify(saved)} ${tail(r)}`);
  }

  // The same for a mode-only edit: a saved file made executable during the
  // web/ step is saved again before checkout resets its mode.
  if (process.platform !== 'win32') {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    const version = join(inst, 'VERSION');
    writeFileSync(version, `${read(version)}local edit\n`);
    const r = cli(['rollback', '--include-web', '--confirm', '--force'], { CO_TEST_NPM_CHMOD: 'VERSION' });
    const rollbackDir = join(inst, '.git', 'career-ops', 'rollback');
    const saved = existsSync(rollbackDir) ? readdirSync(rollbackDir).filter((d) => existsSync(join(rollbackDir, d, 'VERSION'))) : [];
    if (applied.status === 0 && r.status === 0 && saved.length === 2 && /changed during the web\/ restore/.test(r.stdout)) {
      pass('rollback --include-web --force: a saved file whose executable bit changed during the web/ step is saved again');
    } else fail(`mode-only edit during the web/ restore ${JSON.stringify(saved)} ${tail(r)}`);
  }

  // Only the owner's bit is git's executable bit: a saved file going from 744
  // to 645 during the web/ step (any-x both times) is saved again too.
  if (process.platform !== 'win32') {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    const version = join(inst, 'VERSION');
    writeFileSync(version, `${read(version)}local edit\n`);
    chmodSync(version, 0o744);
    const r = cli(['rollback', '--include-web', '--confirm', '--force'], { CO_TEST_NPM_CHMOD: 'VERSION', CO_TEST_NPM_CHMOD_MODE: '645' });
    const rollbackDir = join(inst, '.git', 'career-ops', 'rollback');
    const saved = existsSync(rollbackDir) ? readdirSync(rollbackDir).filter((d) => existsSync(join(rollbackDir, d, 'VERSION'))) : [];
    if (applied.status === 0 && r.status === 0 && saved.length === 2 && /changed during the web\/ restore/.test(r.stdout)) {
      pass('rollback --include-web --force: a saved file that loses the owner\'s executable bit during the web/ step (744 to 645) is saved again');
    } else fail(`owner-bit edit during the web/ restore ${JSON.stringify(saved)} ${tail(r)}`);
  }

  // The backup apply just took, swapped for one from before recover-web (its
  // tree without lib/update-web.mjs).
  const backupWithoutRecoverWeb = () => {
    const backup = git(inst, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n').filter(Boolean)[0];
    const tree = git(inst, 'rev-parse', `${backup}^{tree}`);
    // The fixture's git environment (no inherited GIT_DIR and the like), with
    // an index of its own; each step is checked before its tree is used.
    const env = { ...fb.gitEnv, GIT_INDEX_FILE: join(inst, '.git', 'tmp-index') };
    for (const args of [['read-tree', tree], ['rm', '-q', '--cached', 'lib/update-web.mjs']]) {
      const step = spawnSync('git', args, { cwd: inst, env, encoding: 'utf8' });
      if (step.status !== 0) throw new Error(`git ${args[0]} for the old backup failed: ${step.stderr}`);
    }
    const written = spawnSync('git', ['write-tree'], { cwd: inst, env, encoding: 'utf8' });
    if (written.status !== 0) throw new Error(`git write-tree for the old backup failed: ${written.stderr}`);
    const oldTree = written.stdout.trim();
    rmSync(join(inst, '.git', 'tmp-index'), { force: true });
    const oldBackup = git(inst, 'commit-tree', oldTree, '-p', backup, '-m', 'backup from before recover-web');
    git(inst, 'update-ref', `refs/heads/${backup}`, oldBackup);
  };

  // The backup's updater has no recover-web and the web/ restore failed: the
  // core is not rolled back to it, so the same command can be run again.
  {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    backupWithoutRecoverWeb();
    const versionBefore = read(join(inst, 'VERSION'));
    // Pinned: the retry it names, and the core-only way out, keep both pins.
    const backup = git(inst, 'for-each-ref', '--format=%(objectname)', 'refs/heads/backup-pre-update-*').split('\n')[0];
    const pins = ['--expect-backup', backup, '--expect-head', head()];
    const r = cli(['rollback-pinned', '--include-web', '--confirm', ...pins], { CO_TEST_NPM_FAIL: 'ci' });
    const named = (command) => r.stderr.includes(`run \`node update-system.mjs ${command} ${pins.join(' ')}\` `);
    if (applied.status === 0 && r.status === 4 && /core files were left as they are/.test(r.stderr)
      && named('rollback-pinned --include-web --confirm') && named('rollback-pinned') && read(join(inst, 'VERSION')) === versionBefore
      && existsSync(join(inst, 'lib', 'update-web.mjs'))) {
      pass('rollback --include-web to a backup without recover-web, web/ restore failed: the core is kept, and the retry and the core-only rollback it names keep the pins');
    } else fail(`old backup, failed web/ restore ${tail(r)}`);
  }

  // A plain rollback to a backup without recover-web while a dashboard start
  // is still owed: the manual steps check whose dashboard the service runs
  // before starting it or removing the record (another checkout may hold the
  // per-user service name by now). The git directory is moved out of the
  // checkout (a .git file points to it), so the record's path must come from
  // git, not from a hardcoded .git/.
  {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    backupWithoutRecoverWeb();
    const outside = join(base, 'separate-gitdir');
    renameSync(join(inst, '.git'), outside);
    writeFileSync(join(inst, '.git'), `gitdir: ${outside}\n`);
    try {
      const record = join(outside, 'career-ops', 'web-update', 'restart-pending.json');
      mkdirSync(dirname(record), { recursive: true });
      writeFileSync(record, `${JSON.stringify({ version: 1, run: 'run-earlier', at: new Date().toISOString() })}\n`);
      const r = cli(['rollback']);
      const warning = r.stderr.split('\n').find((line) => line.includes('still owes a dashboard start')) || '';
      const webDirs = [join(inst, 'web'), join(realpathSync(inst), 'web')];
      const records = [record, join(realpathSync(outside), 'career-ops', 'web-update', 'restart-pending.json')];
      // The path an instruction names, whole: `restart-pending.json.bak` is
      // not the record, and `web-old` is not web/.
      const names = (list, text, around) => list.includes((around.exec(text) || [])[1]);
      const [check, unclear, other, start, settled] = [
        warning.slice(warning.indexOf('first check'), warning.indexOf('If the check fails')),
        warning.slice(warning.indexOf('If the check fails'), warning.indexOf('If it prints another')),
        warning.slice(warning.indexOf('If it prints another'), warning.indexOf('If it prints this checkout')),
        warning.slice(warning.indexOf('If it prints this checkout'), warning.indexOf('Once `node web')),
        warning.slice(warning.indexOf('Once `node web')),
      ];
      // On macOS a restart and the status act on the job launchd has loaded,
      // so that job's folder is the check, ahead of the plist.
      const loadedJobFirst = process.platform !== 'darwin'
        || (/launchctl print [^`]*working directory/.test(check) && check.indexOf('launchctl print') < check.indexOf('plutil') && /when no job is loaded/.test(start));
      if (applied.status === 0 && r.status === 0 && loadedJobFirst && /WorkingDirectory/.test(check) && names(webDirs, check, /must print (.*)\. $/)
        && names(records, unclear, /keep (.*) and run the check again later\. $/)
        && names(records, other, /do not start or restart it, and remove (.*), since the start it records /)
        && /start the dashboard with/.test(start) && !/remove /.test(start)
        && names(records, settled, /still prints this checkout's web\/, remove (.*), so a later recover-web /) && !warning.includes(join(inst, '.git', 'career-ops'))) {
        pass('core-only rollback owing a dashboard start: the steps check the service runs this checkout\'s web/ first, keep the record while that is unclear, and name the record in the git directory');
      } else fail(`owed start, core-only rollback: ${JSON.stringify(warning)} ${tail(r)}`);
    } finally {
      rmSync(join(inst, '.git'), { force: true });
      renameSync(outside, join(inst, '.git'));
    }
  }

  // Locally modified tracked file, uncommitted: deferred, nothing under web/ changes.
  for (const [label, commit] of [['uncommitted', false], ['committed by the user', true]]) {
    reset();
    writeFileSync(join(inst, 'web', 'src', 'app', 'page.tsx'), 'export default () => "my edit";\n');
    if (commit) git(inst, 'commit', '-q', '-am', 'my tweak to the dashboard');
    const before = head();
    const edited = sha256(join(inst, 'web', 'src', 'app', 'page.tsx'));
    const r = cli(['apply', '--include-web', '--confirm']);
    if (r.status === 4 && releaseCommitted(before) && webAt() === git(inst, 'rev-parse', `${before}:web`)
      && sha256(join(inst, 'web', 'src', 'app', 'page.tsx')) === edited && existsSync(join(inst, 'web', 'src', 'old-only.ts'))
      && /web\/src\/app\/page\.tsx/.test(r.stderr) && npmCalls().length === 0 && !journalExists()) {
      pass(`a tracked web/ file modified (${label}): core updated, web/ deferred untouched with the file named, exit 4`);
    } else fail(`local modification (${label}) ${tail(r)}`);
  }

  // Main channel.
  {
    reset();
    const r = cli(['apply', '--channel', 'main', '--include-web', '--confirm']);
    if (r.status === 0 && webAt() === mainWeb && diskIs(mainWeb) && read(join(inst, 'web', '.next', 'BUILD_ID')) === '0.3.0') {
      pass('main channel: web/ comes from the same main commit as the core');
    } else fail(`main channel ${tail(r)}`);
  }

} catch (err) {
  fail(`web/ update e2e crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
