#!/usr/bin/env node
/**
 * updater-web-component.test.mjs — lib/update-web.mjs, the transaction behind
 * `update-system.mjs apply --include-web --confirm` (#3269), driven directly.
 *
 * Section 1 checks the constants the updater shares with web/ (service names,
 * the scheduled-scan lock, how npm is run, the exit code, the manifest).
 * Section 3 runs the transaction on a small real git repository: the service
 * managers of every platform, each outcome (updated, deferred, rolled back,
 * current), and crashes at each step, killed in a child process and recovered.
 * Section 4 covers the states a review of the first version found unsafe: a
 * recovery that was itself interrupted, HEAD moving while web/ builds, a
 * merge in progress, edits hidden from git, a journal whose fields point
 * outside web/, and an update interrupted after it was built.
 * The CLI end to end is in updater-web-update-apply.test.mjs and
 * updater-web-update-recovery.test.mjs.
 */
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, cpSync, renameSync } from 'fs';
import { join, dirname } from 'path';
import { pathToFileURL } from 'url';
import { spawnSync } from 'child_process';
import { pass, fail } from './helpers.mjs';
import { ROOT, fixtureBase } from './helpers/web-update-fixture.mjs';

const fb = fixtureBase('co-web-component-');
const { base, gitEnv, git, read, diskVsTree } = fb;

// ── 1. constants shared with web/ ───────────────────────────────

console.log('\n🧪 web/ update: constants shared with web/ and the updater');
const webLib = await import(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href);
const updater = await import(pathToFileURL(join(ROOT, 'update-system.mjs')).href);
{
  const { SERVICE } = await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'web-service.mjs')).href);
  if (JSON.stringify(webLib.WEB_SERVICE) === JSON.stringify(SERVICE)) pass('the dashboard service names match web/src/lib/web-service.mjs');
  else fail(`service names drifted: ${JSON.stringify(webLib.WEB_SERVICE)} vs ${JSON.stringify(SERVICE)}`);

  const { scheduledStorePath, scheduledRunnerResourcePath } = await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'scheduled-runner-path.mjs')).href);
  const cases = [undefined, 'custom/jobs.json', join(base, 'abs-jobs.json')];
  const drift = cases.filter((configured) => {
    const ctx = { dataRoot: join(base, 'dr'), env: configured ? { CAREER_OPS_SCHEDULED_JOBS_PATH: configured } : {} };
    return webLib.scheduledRunnerLockDir(ctx) !== `${scheduledRunnerResourcePath(scheduledStorePath(ctx.dataRoot, configured))}.lock`;
  });
  if (drift.length === 0) pass('the scheduled-scan lock resolves like web/src/lib/scheduled-runner-path.mjs (default, relative, absolute store)');
  else fail(`scheduled-scan lock path drifted for ${JSON.stringify(drift)}`);

  const prepare = await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'web-service-prepare.mjs')).href);
  const npmDrift = ['darwin', 'linux', 'win32'].flatMap((platform) => [true, false].map((has) => ({ platform, has }))).filter(({ platform, has }) => {
    const input = { platform, execPath: join(base, 'node', 'node.exe'), exists: () => has };
    return JSON.stringify(webLib.npmInvocation(input)) !== JSON.stringify(prepare.npmInvocation(input));
  });
  if (npmDrift.length === 0) pass('npm is invoked the way web/src/lib/web-service-prepare.mjs invokes it on every platform');
  else fail(`npmInvocation drifted: ${JSON.stringify(npmDrift)}`);

  if (webLib.WEB_UPDATE_INCOMPLETE_EXIT === updater.WEB_UPDATE_INCOMPLETE_EXIT && webLib.INCLUDE_WEB_FLAG === updater.INCLUDE_WEB_FLAG
    && updater.WEB_UPDATE_INCOMPLETE_EXIT !== updater.UPDATE_APPLIED_INSTALL_FAILED_EXIT && updater.WEB_UPDATE_INCOMPLETE_EXIT !== 1) {
    pass('update-system.mjs and lib/update-web.mjs agree on the flag and on exit code 4, distinct from 1 and 3');
  } else {
    fail('the flag or the web exit code differs between update-system.mjs and lib/update-web.mjs');
  }

  const { SYSTEM_PATHS } = await import(pathToFileURL(join(ROOT, 'lib', 'update-manifest.mjs')).href);
  if (SYSTEM_PATHS.includes('lib/update-web.mjs') && SYSTEM_PATHS.includes('lib/dir-lock.mjs') && !SYSTEM_PATHS.some((p) => p === 'web' || p.startsWith('web/'))) {
    pass('lib/update-web.mjs and lib/dir-lock.mjs ship with the core; web/ is still in no manifest');
  } else {
    fail('manifest: lib/update-web.mjs or lib/dir-lock.mjs missing, or web/ was added to SYSTEM_PATHS');
  }
  const retained = ['node_modules/', '.next/', '.next-dev/', 'out/', 'dist/', '.turbo/', 'next-env.d.ts', 'tsconfig.tsbuildinfo'];
  const carried = ['.env.local', 'notes.md', 'src/node_modules/', 'data/', '.claude/'];
  if (retained.every(webLib.isRetainedOutput) && !carried.some(webLib.isRetainedOutput)) pass('install and build output stays with its tree; everything else under web/ is carried');
  else fail('isRetainedOutput misclassifies an entry');
}

// ── 3. lib/update-web.mjs directly ──────────────────────────────

console.log('\n🧪 web/ update: service managers per platform, and crashes at each step');

// Service commands on every platform, with a recorded runner.
{
  const recorded = [];
  const svcHome = join(base, 'svc-home');
  mkdirSync(join(svcHome, 'Library', 'LaunchAgents'), { recursive: true });
  writeFileSync(join(svcHome, 'Library', 'LaunchAgents', 'io.career-ops.web.plist'), '');
  mkdirSync(join(svcHome, '.config', 'systemd', 'user'), { recursive: true });
  writeFileSync(join(svcHome, '.config', 'systemd', 'user', 'career-ops-web.service'), '');
  const ctxFor = (platform) => ({
    platform, uid: 501, home: svcHome, env: {}, sleep: () => {},
    run: (command, args) => {
      recorded.push([command, ...args].join(' '));
      if (command === 'systemctl' && args[1] === 'is-active') return { status: 0, stdout: 'active\n', stderr: '' };
      if (command === 'schtasks' && args[0] === '/Query') return { status: 0, stdout: 'TaskName: career-ops web\nStatus: Running\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  const seen = {};
  for (const platform of ['darwin', 'linux', 'win32']) {
    recorded.length = 0;
    const ctx = ctxFor(platform);
    const state = webLib.dashboardServiceState(ctx);
    webLib.stopDashboardService(ctx);
    webLib.startDashboardService(ctx);
    seen[platform] = { running: state.running, calls: [...recorded] };
  }
  const plist = join(svcHome, 'Library', 'LaunchAgents', 'io.career-ops.web.plist');
  const expected = {
    darwin: ['launchctl print gui/501/io.career-ops.web', 'launchctl bootout gui/501/io.career-ops.web', `launchctl bootstrap gui/501 ${plist}`],
    linux: ['systemctl --user is-active career-ops-web.service', 'systemctl --user stop career-ops-web.service', 'systemctl --user start career-ops-web.service'],
    win32: ['schtasks /Query /TN career-ops web /FO LIST /V /HRESULT', 'schtasks /End /TN career-ops web', 'schtasks /Run /TN career-ops web'],
  };
  for (const platform of Object.keys(expected)) {
    if (seen[platform].running && JSON.stringify(seen[platform].calls) === JSON.stringify(expected[platform])) {
      pass(`${platform}: reads, stops and starts the dashboard service with its own manager, and nothing else`);
    } else fail(`${platform} service commands: ${JSON.stringify(seen[platform])}`);
  }
  recorded.length = 0;
  const bare = webLib.dashboardServiceState({ ...ctxFor('darwin'), home: join(base, 'no-such-home') });
  const bareLinux = webLib.dashboardServiceState({ ...ctxFor('linux'), home: join(base, 'no-such-home') });
  if (!bare.installed && !bareLinux.installed && recorded.length === 0) pass('no service definition: reported not installed without asking the manager');
  else fail(`missing definition: ${JSON.stringify({ bare, bareLinux, recorded })}`);
}

// Crashes: a child process runs the transaction and is killed at a chosen
// point; recoverWebUpdate() then has to put the previous web/ back.
{
  const repo = join(base, 'crash');
  mkdirSync(repo);
  const write = (rel, text) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  };
  write('web/.gitignore', '/node_modules\n/.next\n.env*.local\n');
  write('web/package.json', '{"name":"w","version":"1.0.0"}\n');
  write('web/package-lock.json', '{"name":"w","version":"1.0.0","lockfileVersion":3}\n');
  write('web/src/a.ts', 'a1\n');
  write('web/src/gone.ts', 'gone\n');
  write('README.md', 'fixture\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'v1');
  const v1Sha = git(repo, 'rev-parse', 'HEAD');
  const v1Web = git(repo, 'rev-parse', 'HEAD:web');
  git(repo, 'checkout', '-q', '-b', 'target');
  write('web/package.json', '{"name":"w","version":"2.0.0"}\n');
  write('web/src/a.ts', 'a2\n');
  write('web/src/b.ts', 'b2\n');
  git(repo, 'rm', '-q', 'web/src/gone.ts');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'v2');
  const target = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');

  const seed = () => {
    for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) git(repo, 'update-index', flag, '--', 'web/src/a.ts');
    rmSync(join(repo, '.git', 'MERGE_HEAD'), { force: true });
    git(repo, 'reset', '-q', '--hard', v1Sha);
    git(repo, 'clean', '-q', '-ffdx');
    rmSync(join(repo, '.git', 'career-ops'), { recursive: true, force: true });
    write('web/node_modules/.installed', '1.0.0');
    write('web/.env.local', 'SECRET=1\n');
    write('web/notes.md', 'notes\n');
  };
  const ctxSource = `
    import * as webLib from ${JSON.stringify(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href)};
    import { mkdirSync, writeFileSync } from 'fs';
    import { join } from 'path';
    export const ctx = webLib.createWebUpdateContext({
      root: ${JSON.stringify(repo)}, dataRoot: ${JSON.stringify(repo)}, env: ${JSON.stringify(gitEnv)},
      locallyModified: () => [], installTimeoutMs: 60000, buildTimeoutMs: 60000, lockWaitMs: 100,
      log: () => {}, warn: () => {},
    });
    ctx.platform = 'none';
    ctx.runNpm = (args, { cwd }) => {
      const dir = join(cwd, args[0] === 'ci' ? 'node_modules' : '.next');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, args[0] === 'ci' ? '.installed' : 'BUILD_ID'), '2.0.0');
      return { status: 0 };
    };
    export { webLib };
  `;
  writeFileSync(join(base, 'crash-ctx.mjs'), ctxSource);
  // The child patches fs before lib/update-web.mjs binds its imports, so the
  // kill lands exactly at the chosen rename or git call.
  const crashScript = (point) => `
    const fs = require('fs');
    const { syncBuiltinESMExports } = require('module');
    const point = ${JSON.stringify(point)};
    let renames = 0;
    const realRename = fs.renameSync;
    fs.renameSync = function (from, to) {
      renames++;
      if (point.rename === renames) process.kill(process.pid, 'SIGKILL');
      return realRename.apply(this, arguments);
    };
    syncBuiltinESMExports();
    import(${JSON.stringify(pathToFileURL(join(base, 'crash-ctx.mjs')).href)}).then(async ({ ctx, webLib }) => {
      if (point.afterGit) {
        for (const key of ['git', 'gitEnv']) {
          const real = ctx[key];
          ctx[key] = (...all) => {
            const out = real(...all);
            const args = key === 'gitEnv' ? all.slice(1) : all;
            if (args[0] === point.afterGit) process.kill(process.pid, 'SIGKILL');
            return out;
          };
        }
      }
      // Not killed: the child ends on its own once the transaction returns.
      await webLib.updateWebComponent(ctx, { source: ${JSON.stringify(target)}, label: 'crash', message: () => 'chore: auto-update system files to v0: web/ 1.0.0 -> 2.0.0' });
    });
  `;
  const { ctx } = await import(pathToFileURL(join(base, 'crash-ctx.mjs')).href);
  // Renames, in order: the journal's own writes (atomic rename each), the two
  // carried entries, web/ to previous, staged to web/. Found by counting, not
  // assumed, so a new journal write does not silently move the crash point.
  const journalRenamesBefore = (phase) => ['staging', 'carrying', 'swapping', 'swapped', 'committing', 'committed', 'preparing', 'prepared', 'done'].indexOf(phase) + 1;
  const points = [
    { label: 'while carrying local files into the new tree', point: { rename: journalRenamesBefore('carrying') + 2 } },
    { label: 'between the two renames of the swap', point: { rename: journalRenamesBefore('swapping') + 2 + 2 } },
    { label: 'right after HEAD moved to the web/ commit, before it was recorded', point: { afterGit: 'update-ref' } },
  ];
  for (const { label, point } of points) {
    seed();
    const child = spawnSync(process.execPath, ['-e', crashScript(point)], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
    const killed = child.status !== 0 && webLib.readWebJournal(ctx) !== null;
    let result;
    try {
      result = webLib.recoverWebUpdate(ctx);
    } catch (err) {
      result = { status: 'threw', error: err.message };
    }
    const { changed, extra } = diskVsTree(repo, v1Web);
    const disk = changed.join(',');
    const untracked = extra.join(',');
    if (killed && result.status === 'restored' && git(repo, 'rev-parse', 'HEAD') === v1Sha && disk === '' && untracked === 'web/notes.md'
      && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && read(join(repo, 'web', 'node_modules', '.installed')) === '1.0.0'
      && webLib.readWebJournal(ctx) === null && git(repo, 'status', '--porcelain', '--untracked-files=no') === '') {
      pass(`killed ${label}: recovery restores the previous web/, its local files, HEAD and the index`);
    } else {
      fail(`killed ${label}: killed=${killed} ${JSON.stringify(result)} head=${git(repo, 'rev-parse', 'HEAD') === v1Sha} disk=${JSON.stringify(disk)} untracked=${JSON.stringify(untracked)} ${child.stderr.slice(-300)}`);
    }
  }
  // A journal that cannot be parsed is reported, never guessed at.
  seed();
  mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
  writeFileSync(join(webLib.webUpdateDir(ctx), 'journal.json'), '{ truncated');
  try {
    webLib.recoverWebUpdate(ctx);
    fail('an unreadable journal was recovered from without a word');
  } catch (err) {
    if (/cannot be read/.test(err.message) && existsSync(join(webLib.webUpdateDir(ctx), 'journal.json'))) pass('an unreadable journal stops recovery with the path to inspect, and is kept');
    else fail(`unreadable journal: ${err.message}`);
  }

  // The transaction's other outcomes, in process. The service manager is
  // launchd here whatever this machine runs: ctx.run answers for it.
  const targetWeb = git(repo, 'rev-parse', `${target}:web`);
  const withPlist = join(base, 'tx-home-service');
  mkdirSync(join(withPlist, 'Library', 'LaunchAgents'), { recursive: true });
  writeFileSync(join(withPlist, 'Library', 'LaunchAgents', 'io.career-ops.web.plist'), '');
  const withoutPlist = join(base, 'tx-home-empty');
  mkdirSync(withoutPlist, { recursive: true });
  const txn = async ({ service = null, npmFail = '', startFail = false, duringNpm = null } = {}) => {
    const c = webLib.createWebUpdateContext({
      root: repo, dataRoot: repo, env: gitEnv, locallyModified: () => [],
      installTimeoutMs: 60_000, buildTimeoutMs: 60_000, lockWaitMs: 100, log: () => {}, warn: () => {},
    });
    const events = [];
    let state = service;
    Object.assign(c, { platform: 'darwin', uid: 501, home: service ? withPlist : withoutPlist, sleep: () => {} });
    c.run = (command, args) => {
      events.push(`${command} ${args[0]}`);
      if (args[0] === 'print') return state === 'running' ? { status: 0, stdout: '', stderr: '' } : { status: 113, stdout: '', stderr: 'not found' };
      if (args[0] === 'bootout') { state = 'stopped'; return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'bootstrap') {
        if (startFail) return { status: 5, stdout: '', stderr: 'Bootstrap failed: 5' };
        state = 'running';
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    c.runNpm = (args, { cwd }) => {
      events.push(`npm ${args[0]}`);
      if (duringNpm) duringNpm(args);
      if (npmFail === args[0]) return { status: 1 };
      const dir = join(cwd, args[0] === 'ci' ? 'node_modules' : '.next');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, args[0] === 'ci' ? '.installed' : 'BUILD_ID'), '2.0.0');
      return { status: 0 };
    };
    const result = await webLib.updateWebComponent(c, { source: target, label: 'test', message: () => 'chore: auto-update system files to v0: web/ 1.0.0 -> 2.0.0' });
    return { result, events, state: () => state };
  };
  const repoHead = () => git(repo, 'rev-parse', 'HEAD');
  const repoWeb = () => { try { return git(repo, 'rev-parse', '--verify', '--quiet', 'HEAD:web'); } catch { return ''; } };
  const repoDiskIs = (tree, allowed = ['web/notes.md']) => {
    const { changed, extra } = diskVsTree(repo, tree);
    return changed.length === 0 && extra.every((f) => allowed.includes(f));
  };
  const updatedTo = (result) => result.status === 'updated' && repoWeb() === targetWeb && repoDiskIs(targetWeb)
    && git(repo, 'rev-parse', 'HEAD^') === v1Sha && read(join(repo, 'web', 'node_modules', '.installed')) === '2.0.0'
    && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && git(repo, 'status', '--porcelain', '--untracked-files=no') === '';
  const untouched = () => repoHead() === v1Sha && repoDiskIs(v1Web) && read(join(repo, 'web', 'node_modules', '.installed')) === '1.0.0'
    && webLib.readWebJournal(ctx) === null;

  {
    seed();
    const { result, events, state } = await txn({ service: 'running' });
    if (updatedTo(result) && JSON.stringify(events) === JSON.stringify(['launchctl print', 'launchctl bootout', 'npm ci', 'npm run', 'launchctl bootstrap']) && state() === 'running') {
      pass('running service: stopped before the swap, started after install and build; web/ committed in one commit on top');
    } else fail(`running service: ${JSON.stringify({ result, events, state: state() })}`);
  }
  {
    seed();
    const { result, events, state } = await txn({ service: 'stopped' });
    if (updatedTo(result) && !events.some((e) => /bootout|bootstrap/.test(e)) && state() === 'stopped') pass('installed service that is not running: left stopped');
    else fail(`stopped service: ${JSON.stringify({ result, events })}`);
  }
  {
    seed();
    const { result, events } = await txn();
    if (updatedTo(result) && !events.some((e) => e.startsWith('launchctl')) && readdirSync(withoutPlist).length === 0) {
      pass('no service configured: the manager is not asked, nothing is installed or started');
    } else fail(`no service: ${JSON.stringify({ result, events })}`);
  }
  {
    seed();
    const { result, state } = await txn({ service: 'running', startFail: true });
    if (result.status === 'updated' && /could not start/.test(result.serviceError || '') && repoWeb() === targetWeb && state() === 'stopped') {
      pass('the service does not start again after a good build: web/ is kept and the failure is returned');
    } else fail(`restart failure: ${JSON.stringify(result)}`);
  }
  {
    seed();
    const { result, events, state } = await txn({ service: 'running', npmFail: 'ci' });
    if (result.status === 'rolled-back' && untouched() && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n'
      && events.at(-1) === 'launchctl bootstrap' && state() === 'running' && !existsSync(join(webLib.webUpdateDir(ctx), result.run || 'none'))) {
      pass('npm ci fails: commit undone, previous tree back with its node_modules, service started again on it');
    } else fail(`failed install: ${JSON.stringify({ result, events })}`);
  }
  {
    seed();
    write('web/src/b.ts', 'mine\n');
    const { result, events } = await txn({ service: 'running' });
    if (result.status === 'deferred' && result.plan?.untrackedCollisions?.includes('web/src/b.ts') && read(join(repo, 'web', 'src', 'b.ts')) === 'mine\n'
      && repoHead() === v1Sha && !events.some((e) => /bootout|npm/.test(e))) {
      pass('untracked file where the target ships one: deferred before the service is stopped, file kept');
    } else fail(`untracked collision: ${JSON.stringify({ result, events })}`);
  }
  {
    seed();
    write('web/src/a.ts', 'my edit\n');
    const { result } = await txn();
    if (result.status === 'deferred' && JSON.stringify(result.plan?.localChanges) === JSON.stringify(['web/src/a.ts']) && read(join(repo, 'web', 'src', 'a.ts')) === 'my edit\n' && repoHead() === v1Sha) {
      pass('an uncommitted edit to a file the target changes: deferred, the edit kept');
    } else fail(`local edit: ${JSON.stringify(result)}`);
  }
  {
    seed();
    const { tryAcquireDirLockSync, releaseOrWarn } = await import(pathToFileURL(join(ROOT, 'lib', 'dir-lock.mjs')).href);
    mkdirSync(join(repo, 'data'), { recursive: true });
    const lock = tryAcquireDirLockSync(webLib.scheduledRunnerLockDir({ dataRoot: repo, env: {} }), { staleMs: 60_000, owner: { holder: 'scan' } });
    const { result, events } = await txn({ service: 'running' });
    if (lock) releaseOrWarn(lock);
    if (result.status === 'deferred' && /scheduled scan/.test(result.reason) && untouched() && !events.some((e) => /bootout/.test(e))) {
      pass('a running scheduled scan: deferred before anything is stopped or moved');
    } else fail(`scheduled scan: ${JSON.stringify({ result, events })}`);
  }
  {
    seed();
    rmSync(join(repo, 'web'), { recursive: true, force: true });
    const { result } = await txn();
    if (result.status === 'updated' && repoWeb() === targetWeb && repoDiskIs(targetWeb, [])) pass('web/ missing on disk: the target\'s web/ is installed');
    else fail(`missing web/: ${JSON.stringify(result)}`);
  }
  {
    seed();
    git(repo, 'rm', '-r', '-q', '--cached', 'web');
    git(repo, 'commit', '-q', '-m', 'web untracked');
    const untrackedHead = repoHead();
    const { result } = await txn();
    if (result.status === 'deferred' && /not tracked/.test(result.reason) && repoHead() === untrackedHead && existsSync(join(repo, 'web', 'src', 'a.ts'))) {
      pass('web/ on disk but not tracked: deferred, because shipped and own files cannot be told apart');
    } else fail(`untracked web/: ${JSON.stringify(result)}`);
    rmSync(join(repo, 'web'), { recursive: true, force: true });
    const second = await txn();
    if (second.result.status === 'updated' && repoWeb() === targetWeb && git(repo, 'rev-parse', 'HEAD^') === untrackedHead && repoDiskIs(targetWeb, [])) {
      pass('web/ neither tracked nor on disk: the target\'s web/ is added in one commit');
    } else fail(`absent web/: ${JSON.stringify(second.result)}`);
  }
  {
    // The plain rollback's notice: named when the backup's web/ differs, silent when not.
    seed();
    const differs = updater.webRollbackNotice('target', repo);
    const same = updater.webRollbackNotice(v1Sha, repo);
    if (/restore it from target too: node update-system\.mjs rollback --include-web --confirm/.test(differs) && same === '') {
      pass('plain rollback: names rollback --include-web --confirm only when the backup\'s web/ differs');
    } else fail(`webRollbackNotice: ${JSON.stringify({ differs, same })}`);
  }
  {
    seed();
    await txn();
    const after = repoHead();
    const { result, events } = await txn();
    if (result.status === 'current' && repoHead() === after && events.length === 0) pass('web/ already the target\'s: nothing is stopped, installed or committed');
    else fail(`current web/: ${JSON.stringify({ result, events })}`);
  }

  // ── 4. states a review of the first version found unsafe ──────
  console.log('\n🧪 web/ update: interrupted recovery, moved HEAD, merges, hidden edits, journal fields');
  const runName = 'run-20260101T000000Z-abcdef';
  const journalPath = () => join(webLib.webUpdateDir(ctx), 'journal.json');
  const putJournal = (fields) => {
    mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
    writeFileSync(journalPath(), JSON.stringify({
      version: 1, run: runName, source: target, headBefore: v1Sha, hadWeb: true, from: '1.0.0', to: '2.0.0',
      carried: ['.env.local', 'notes.md', 'node_modules/'], ignoredCollisions: [], service: { running: false }, ...fields,
    }));
  };
  {
    // A recovery killed after it moved the new tree aside and before it moved
    // the carried files back: they are in failed/, and a second recovery must
    // find them there rather than delete them with the run directory.
    seed();
    const runDir = join(webLib.webUpdateDir(ctx), runName);
    mkdirSync(runDir, { recursive: true });
    renameSync(join(repo, 'web'), join(runDir, 'previous'));
    mkdirSync(join(runDir, 'failed'));
    for (const rel of ['.env.local', 'notes.md']) renameSync(join(runDir, 'previous', rel), join(runDir, 'failed', rel));
    writeFileSync(join(runDir, 'failed', 'package.json'), '{"name":"w","version":"2.0.0"}\n');
    putJournal({ phase: 'swapped' });
    const result = webLib.recoverWebUpdate(ctx);
    if (result.status === 'restored' && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && read(join(repo, 'web', 'notes.md')) === 'notes\n'
      && repoDiskIs(v1Web) && !existsSync(runDir) && webLib.readWebJournal(ctx) === null) {
      pass('a recovery interrupted half way: run again, it finds your carried files in the failed tree and keeps them');
    } else fail(`interrupted recovery: ${JSON.stringify(result)} env=${existsSync(join(repo, 'web', '.env.local'))} runDir=${existsSync(runDir)}`);
  }
  {
    // The run directory gone after the swap, with no restore under way: the old
    // tree cannot be put back, and recovery says so instead of claiming it did.
    seed();
    putJournal({ phase: 'committed' });
    let message = '';
    try { webLib.recoverWebUpdate(ctx); } catch (err) { message = err.message; }
    if (/previous web\/ .* is missing/.test(message) && existsSync(journalPath()) && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n') {
      pass('the previous tree missing after the swap: recovery refuses, says why, and keeps the journal');
    } else fail(`missing previous tree: ${JSON.stringify(message)}`);
  }
  {
    // HEAD moves on (a commit of the user's) while web/ builds, and the build
    // fails: the files still go back, HEAD is left alone, and the result says
    // what to do with the web/ commit that stays in history.
    seed();
    let userCommit = '';
    const { result } = await txn({
      npmFail: 'run',
      duringNpm: (args) => {
        if (args[0] !== 'ci') return;
        writeFileSync(join(repo, 'user.txt'), 'mine\n');
        git(repo, 'add', 'user.txt');
        git(repo, 'commit', '-q', '-m', 'user commit during the build');
        userCommit = git(repo, 'rev-parse', 'HEAD');
      },
    });
    if (result.status === 'rolled-back' && /neither the web\/ update commit/.test(result.headNote || '') && repoHead() === userCommit
      && git(repo, 'rev-parse', 'HEAD^^') === v1Sha && result.commit === git(repo, 'rev-parse', 'HEAD^')
      && read(join(repo, 'web', 'node_modules', '.installed')) === '1.0.0' && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n'
      && read(join(repo, 'web', 'src', 'a.ts')) === 'a1\n' && webLib.readWebJournal(ctx) === null) {
      pass('HEAD moved during the build, then the build failed: previous web/ back, HEAD untouched, the web/ commit named');
    } else fail(`moved HEAD: ${JSON.stringify(result)} head=${repoHead()} user=${userCommit}`);
  }
  {
    // A merge in progress: deferred before anything is stopped or moved, and
    // the merge state is not consumed by the web/ commit.
    seed();
    const mergeHead = join(repo, git(repo, 'rev-parse', '--git-path', 'MERGE_HEAD'));
    writeFileSync(mergeHead, `${target}\n`);
    const { result, events } = await txn({ service: 'running' });
    if (result.status === 'deferred' && /merge is in progress/.test(result.reason) && events.length === 0 && untouched() && existsSync(mergeHead)) {
      pass('a merge in progress: deferred before the service is touched, MERGE_HEAD left as it was');
    } else fail(`merge in progress: ${JSON.stringify({ result, events })}`);
    rmSync(mergeHead, { force: true });
  }
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    // An edit git was told not to look at: invisible to git diff, so it would
    // have been replaced without a word.
    seed();
    writeFileSync(join(repo, 'web', 'src', 'a.ts'), 'my edit\n');
    git(repo, 'update-index', flag, '--', 'web/src/a.ts');
    const { result } = await txn();
    if (result.status === 'deferred' && /assume-unchanged or skip-worktree/.test(result.reason) && result.plan?.localChanges?.includes('web/src/a.ts')
      && read(join(repo, 'web', 'src', 'a.ts')) === 'my edit\n' && repoHead() === v1Sha) {
      pass(`a file marked ${flag.slice(2)} under web/: deferred, the edit kept`);
    } else fail(`${flag}: ${JSON.stringify(result)}`);
  }
  {
    // Journal fields become paths and refs; ones this module would never write
    // are refused before anything is renamed or deleted.
    const tampered = [
      ['a run name that climbs out of the run directory', { phase: 'swapped', run: '../..' }],
      ['a carried path that climbs out of web/', { phase: 'swapped', carried: ['../outside'] }],
      ['an absolute carried path', { phase: 'swapped', carried: [join(base, 'outside')] }],
      ['a headBefore that is not a commit id', { phase: 'committed', headBefore: 'main~3' }],
    ];
    for (const [label, fields] of tampered) {
      seed();
      putJournal(fields);
      let message = '';
      try { webLib.recoverWebUpdate(ctx); } catch (err) { message = err.message; }
      if (/cannot be read \(its /.test(message) && existsSync(journalPath()) && existsSync(webLib.webUpdateDir(ctx)) && repoDiskIs(v1Web) && repoHead() === v1Sha) {
        pass(`journal with ${label}: refused, nothing renamed, deleted or reset`);
      } else fail(`journal with ${label}: ${JSON.stringify(message)}`);
    }
  }
  {
    // A restore that began after a good build (the 'prepared' write had
    // failed) and stopped with web/ moved aside: the carried files are in the
    // previous tree and in a suffixed failed tree. Recovery must finish that
    // restore, never "finish forward" and delete both trees with web/ missing.
    seed();
    const runDir = join(webLib.webUpdateDir(ctx), runName);
    mkdirSync(runDir, { recursive: true });
    renameSync(join(repo, 'web'), join(runDir, 'previous'));
    renameSync(join(runDir, 'previous', 'notes.md'), join(runDir, 'notes.tmp'));
    mkdirSync(join(runDir, 'failed'));
    mkdirSync(join(runDir, 'failed-1'));
    renameSync(join(runDir, 'notes.tmp'), join(runDir, 'failed-1', 'notes.md'));
    putJournal({ phase: 'prepared', restoring: true });
    const result = webLib.recoverWebUpdate(ctx);
    if (result.status === 'restored' && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && read(join(repo, 'web', 'notes.md')) === 'notes\n'
      && repoDiskIs(v1Web) && webLib.readWebJournal(ctx) === null) {
      pass('a restore under way at phase prepared: recovery completes it, including files set aside in failed-<time>/');
    } else fail(`restoring at prepared: ${JSON.stringify(result)} web=${existsSync(join(repo, 'web'))}`);
  }
  {
    // Names that are ordinary files on POSIX but a drive or a separator on Windows.
    const journal = { version: 1, run: runName, phase: 'swapped', headBefore: v1Sha, carried: ['a:b.txt', 'x\\y'], ignoredCollisions: [] };
    if (webLib.journalProblem(journal, 'linux') === '' && webLib.journalProblem(journal, 'darwin') === '' && webLib.journalProblem(journal, 'win32') !== '') {
      pass('journal paths: `a:b.txt` and `x\\y` are accepted on POSIX and refused on Windows');
    } else fail(`platform paths: ${webLib.journalProblem(journal, 'linux')} / ${webLib.journalProblem(journal, 'win32')}`);
  }
  {
    // Interrupted after install and build succeeded (phase prepared): the new
    // web/ is complete, so recovery finishes forward rather than undoing it.
    seed();
    const { result } = await txn();
    const updatedHead = repoHead();
    const runDir = join(webLib.webUpdateDir(ctx), runName);
    mkdirSync(join(runDir, 'previous'), { recursive: true });
    putJournal({ phase: 'prepared', newCommit: updatedHead });
    const recovered = webLib.recoverWebUpdate(ctx);
    if (result.status === 'updated' && recovered.status === 'finished' && repoHead() === updatedHead && repoWeb() === targetWeb
      && !existsSync(runDir) && webLib.readWebJournal(ctx) === null) {
      pass('interrupted after a successful build: recovery keeps the new web/ and only cleans up');
    } else fail(`prepared: ${JSON.stringify({ result, recovered })}`);
  }
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
