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
import fsCjs, { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, cpSync, renameSync, chmodSync, symlinkSync } from 'fs';
import { syncBuiltinESMExports } from 'module';
import { join, dirname } from 'path';
import { pathToFileURL } from 'url';
import { spawn, spawnSync } from 'child_process';
import { pass, fail } from './helpers.mjs';
import { ROOT, fixtureBase } from './helpers/web-update-fixture.mjs';

/** XML-escapes a path for a plist, as web/src/lib/web-service.mjs does. */
const xmlEscape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const fb = fixtureBase('co-web-component-');
const { base, gitEnv, git, read, diskVsTree } = fb;

// ── 1. constants shared with web/ ───────────────────────────────

console.log('\n🧪 web/ update: constants shared with web/ and the updater');
const webLib = await import(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href);
const updater = await import(pathToFileURL(join(ROOT, 'update-system.mjs')).href);
// update-system.mjs ships tests/ without web/: the checks against web/'s own
// modules run where web/ is.
const hasWeb = existsSync(join(ROOT, 'web', 'src', 'lib', 'web-service.mjs'));
if (!hasWeb) pass('constants shared with web/: skipped, this checkout has no web/');
if (hasWeb) {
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

  const sh = read(join(ROOT, 'web', 'scripts', 'install-scan-schedule.sh'));
  const ps1 = read(join(ROOT, 'web', 'scripts', 'install-scan-schedule.ps1'));
  if (sh.includes(`LABEL=${webLib.SCAN_SCHEDULE.launchdLabel}\n`) && sh.includes(`MARKER='${webLib.SCAN_SCHEDULE.cronMarker}'`)
    && ps1.includes(`$taskName = '${webLib.SCAN_SCHEDULE.taskName}'`) && sh.includes("TICK=\"touch '$STORE.tick'\"")
    && /'--env', "\$name=\$value"/.test(ps1)) {
    pass('the scheduled-scan job names, its tick command and its --env arguments match web/scripts/install-scan-schedule.sh and .ps1');
  } else fail('the scheduled-scan job definition drifted from web/scripts/install-scan-schedule.*');

  const prepare = await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'web-service-prepare.mjs')).href);
  const npmDrift = ['darwin', 'linux', 'win32'].flatMap((platform) => [true, false].map((has) => ({ platform, has }))).filter(({ platform, has }) => {
    const input = { platform, execPath: join(base, 'node', 'node.exe'), exists: () => has };
    return JSON.stringify(webLib.npmInvocation(input)) !== JSON.stringify(prepare.npmInvocation(input));
  });
  if (npmDrift.length === 0) pass('npm is invoked the way web/src/lib/web-service-prepare.mjs invokes it on every platform');
  else fail(`npmInvocation drifted: ${JSON.stringify(npmDrift)}`);
}
{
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
  // The checkout the definitions run in: this one's web/, as web-service.mjs writes it.
  const svcRoot = join(base, 'svc-checkout');
  const svcWeb = join(svcRoot, 'web');
  mkdirSync(svcWeb, { recursive: true });
  const plistFile = join(svcHome, 'Library', 'LaunchAgents', 'io.career-ops.web.plist');
  const unitFile = join(svcHome, '.config', 'systemd', 'user', 'career-ops-web.service');
  const writeDefinitions = (workDir) => {
    mkdirSync(dirname(plistFile), { recursive: true });
    writeFileSync(plistFile, `<dict>\n  <key>WorkingDirectory</key>\n  <string>${xmlEscape(workDir)}</string>\n</dict>\n`);
    mkdirSync(dirname(unitFile), { recursive: true });
    writeFileSync(unitFile, `[Service]\nWorkingDirectory=${workDir.replace(/%/g, '%%')}\nExecStart="node" "scripts/start.mjs"\n`);
  };
  writeDefinitions(svcWeb);
  let taskWorkDir = svcWeb;
  // The systemd user manager answers with the unit it has loaded: the unit
  // file under the given home, when there is one.
  const shownUnit = (home) => {
    const file = join(home, '.config', 'systemd', 'user', 'career-ops-web.service');
    if (!existsSync(file)) return { status: 0, stdout: 'LoadState=not-found\nFragmentPath=\nWorkingDirectory=\n', stderr: '' };
    const dir = (/^WorkingDirectory=(.*)$/m.exec(readFileSync(file, 'utf-8')) || [])[1] || '';
    return { status: 0, stdout: `LoadState=loaded\nFragmentPath=${file}\nWorkingDirectory=${dir.replace(/%%/g, '%')}\n`, stderr: '' };
  };
  const ctxFor = (platform, home = svcHome) => ({
    platform, uid: 501, home, env: {}, root: svcRoot, caseInsensitive: false, sleep: () => {},
    run: (command, args) => {
      recorded.push([command, ...args].join(' '));
      if (command === 'systemctl' && args[1] === 'show') return shownUnit(home);
      if (command === 'systemctl' && args[1] === 'is-active') return { status: 0, stdout: 'active\n', stderr: '' };
      if (command === 'powershell.exe') return { status: 0, stdout: `4\r\n${taskWorkDir}\r\n`, stderr: '' };
      // launchd reports the job as it loaded it: the folder the plist under
      // the given home names, when there is one.
      if (command === 'launchctl' && args[0] === 'print') {
        const file = join(home, 'Library', 'LaunchAgents', 'io.career-ops.web.plist');
        const dir = existsSync(file) ? (/<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(readFileSync(file, 'utf-8')) || [])[1] || '' : '';
        return { status: 0, stdout: dir ? `\tworking directory = ${dir.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')}\n` : '', stderr: '' };
      }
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
  // The task query treats only Task Scheduler's "no such task" as absent: any
  // other error leaves the script with exit 1, which reads as unreadable.
  const taskQuery = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ${webLib.windowsTaskQuery('career-ops web')}`;
  if (/-ErrorVariable e\b/.test(taskQuery) && /Category -ne 'ObjectNotFound'/.test(taskQuery) && /exit 1/.test(taskQuery) && taskQuery.includes("-TaskName 'career-ops web'")) {
    pass('win32: the task query reports any error but "no such task" as a failure, not as an absent task');
  } else fail(`win32 task query: ${taskQuery}`);
  const expected = {
    darwin: ['launchctl print gui/501/io.career-ops.web', 'launchctl bootout gui/501/io.career-ops.web', `launchctl bootstrap gui/501 ${plist}`],
    linux: [
      'systemctl --user show -p LoadState -p FragmentPath -p WorkingDirectory career-ops-web.service',
      'systemctl --user is-active career-ops-web.service',
      'systemctl --user stop career-ops-web.service',
      // Before the start: the unit the manager has loaded must still run this checkout's web/.
      'systemctl --user show -p LoadState -p FragmentPath -p WorkingDirectory career-ops-web.service',
      'systemctl --user start career-ops-web.service',
    ],
    win32: [
      taskQuery,
      'schtasks /End /TN career-ops web',
      // Before the start: the task must still run this checkout's web/.
      taskQuery,
      'schtasks /Run /TN career-ops web',
    ],
  };
  for (const platform of Object.keys(expected)) {
    if (seen[platform].running && JSON.stringify(seen[platform].calls) === JSON.stringify(expected[platform])) {
      pass(`${platform}: reads, stops and starts the dashboard service with its own manager, and nothing else`);
    } else fail(`${platform} service commands: ${JSON.stringify(seen[platform])}`);
  }
  recorded.length = 0;
  // launchd answers for the job itself: 113 when it has none loaded.
  const noPlist = (print) => {
    const c = ctxFor('darwin', join(base, 'no-such-home'));
    const recording = c.run;
    return { ...c, run: (command, args) => { const out = recording(command, args); return command === 'launchctl' && args[0] === 'print' ? print : out; } };
  };
  const bare = webLib.dashboardServiceState(noPlist({ status: 113, stdout: '', stderr: 'Could not find service' }));
  const bareLinux = webLib.dashboardServiceState(ctxFor('linux', join(base, 'no-such-home')));
  // Each manager is asked once, read-only, and says it has no such job or
  // unit; nothing is stopped or started.
  if (!bare.installed && !bareLinux.installed && JSON.stringify(recorded) === JSON.stringify([
    'launchctl print gui/501/io.career-ops.web', 'systemctl --user show -p LoadState -p FragmentPath -p WorkingDirectory career-ops-web.service'])) {
    pass('no service definition: reported not installed, after one read-only query to launchd or the systemd user manager');
  }
  else fail(`missing definition: ${JSON.stringify({ bare, bareLinux, recorded })}`);
  // The plist was deleted but launchd still has the job loaded: a dashboard
  // may be running on web/, and it is not taken for an absent one.
  recorded.length = 0;
  const orphan = (() => { try { webLib.dashboardServiceState(noPlist({ status: 0, stdout: '\tstate = running\n', stderr: '' })); return 'answered'; } catch (err) { return err.message; } })();
  // Absent only on launchd's own "no such job": no session to hold one (112),
  // or no launchctl at all. A query that timed out or failed some other way
  // says nothing about a job that may be loaded, and defers as well.
  const answered = (print) => { try { return webLib.dashboardServiceState(noPlist(print)).installed ? 'installed' : 'absent'; } catch (err) { return err.message; } };
  const absent = [
    { status: 112, stdout: '', stderr: 'Bad request.\nCould not find domain for user gui: 501' },
    { status: 1, stdout: '', stderr: 'spawnSync launchctl ENOENT', missing: true },
  ].map(answered);
  const unknown = [
    { status: 1, stdout: '', stderr: 'launchctl did not finish within 180s' },
    { status: 5, stdout: '', stderr: 'Input/output error' },
  ].map(answered);
  if (/launchd still has the dashboard job io\.career-ops\.web loaded, but its plist is gone/.test(orphan) && /launchctl bootout gui\/501\/io\.career-ops\.web/.test(orphan)
    && absent.every((a) => a === 'absent') && unknown.every((m) => /launchctl print did not say whether the dashboard job io\.career-ops\.web is loaded \(/.test(m))
    && recorded.every((call) => call.startsWith('launchctl print '))) {
    pass('darwin, no plist: a job launchd still has loaded, and a query that times out or fails, both throw (the update defers); only "no such job" reads as not installed');
  } else fail(`launchd without a plist: ${JSON.stringify({ orphan, absent, unknown, recorded })}`);

  // Another checkout's dashboard (one service name per user): seen, left alone,
  // never started from here; a definition that names no folder cannot be judged.
  const otherWeb = join(base, 'other-checkout', 'web');
  writeDefinitions(otherWeb);
  taskWorkDir = otherWeb;
  recorded.length = 0;
  const others = ['darwin', 'linux', 'win32'].map((platform) => webLib.dashboardServiceState(ctxFor(platform)));
  const startRefused = ['darwin', 'linux', 'win32'].map((platform) => {
    try { webLib.startDashboardService(ctxFor(platform)); return 'started'; } catch (err) { return err.message; }
  });
  // Read-only queries only: nothing stopped or started.
  const askedManager = recorded.filter((call) => !call.startsWith('powershell.exe') && !call.startsWith('systemctl --user show ') && !call.startsWith('launchctl print ')).length;
  if (others.every((o) => o.installed && !o.running && o.detail.includes(otherWeb)) && askedManager === 0
    && startRefused.every((m) => /was not started: .* runs .*other-checkout/.test(m))) {
    pass('a dashboard running another checkout\'s web/: reported installed and not this one\'s, never stopped or started from here');
  } else fail(`other checkout's dashboard: ${JSON.stringify({ others, startRefused, recorded })}`);
  {
    // launchd runs the job as it was when loaded, and a stop acts on that
    // job: an install interrupted between writing the plist and loading it
    // leaves the two naming different checkouts. The web/ the loaded job
    // runs in is read from launchd's own report.
    const loadedIn = (dir) => {
      const c = ctxFor('darwin');
      const recording = c.run;
      const print = { status: 0, stdout: `gui/501/io.career-ops.web = {\n\tstate = running\n\n\tprogram = /bin/sh\n\tworking directory = ${dir}\n\n\tpid = 4242\n}\n`, stderr: '' };
      try {
        return webLib.dashboardServiceState({ ...c, run: (command, args) => { const out = recording(command, args); return command === 'launchctl' && args[0] === 'print' ? print : out; } });
      } catch (err) {
        return err.message;
      }
    };
    recorded.length = 0;
    // The plist names another checkout (as written above); the loaded job is this one's.
    const oursLoaded = loadedIn(svcWeb);
    writeDefinitions(svcWeb);
    // The plist names this checkout; the loaded job is another's.
    const othersLoaded = loadedIn(otherWeb);
    const agree = loadedIn(svcWeb);
    writeDefinitions(otherWeb);
    if (typeof oursLoaded === 'string' && /launchd runs the dashboard job io\.career-ops\.web in this checkout's web\/, but .* now names .*other-checkout/.test(oursLoaded)
      && othersLoaded.installed && !othersLoaded.running && /launchd has loaded runs .*other-checkout.*not this checkout's web\//.test(othersLoaded.detail)
      && agree.running === true && agree.started === true && !agree.detail && recorded.every((call) => call.startsWith('launchctl print '))) {
      pass('darwin: the loaded dashboard job\'s folder is read from launchd: another checkout\'s job under this checkout\'s plist is left alone, this checkout\'s job under another\'s plist defers');
    } else fail(`loaded dashboard job and its plist: ${JSON.stringify({ oursLoaded, othersLoaded, agree, recorded })}`);
  }
  if (process.platform !== 'win32') {
    // A plist that cannot be looked at (here: its folder is a link to itself)
    // is not an absent one: launchd may still run that dashboard.
    const loopHome = join(base, 'svc-home-loop');
    mkdirSync(join(loopHome, 'Library'), { recursive: true });
    symlinkSync('LaunchAgents', join(loopHome, 'Library', 'LaunchAgents'));
    const outcome = (fn) => { try { fn(ctxFor('darwin', loopHome)); return 'answered'; } catch (err) { return `${err.gone ? 'gone: ' : ''}${err.message}`; } };
    const state = outcome(webLib.dashboardServiceState);
    const start = outcome(webLib.startDashboardService);
    if ([state, start].every((m) => /^the dashboard service definition \(.*io\.career-ops\.web\.plist\) could not be read/.test(m))) {
      pass('darwin: a plist that cannot be looked at throws (the update defers, an owed start is kept); only a missing one is "not installed"');
    } else fail(`unreadable plist: ${JSON.stringify({ state, start })}`);
  }
  writeFileSync(plistFile, '<dict></dict>\n');
  const unnamed = (() => { try { webLib.dashboardServiceState(ctxFor('darwin')); return 'read'; } catch (err) { return err.message; } })();
  if (/does not say which web\/ it runs/.test(unnamed)) pass('a definition that names no folder: its owner cannot be told, so it throws (the update defers)');
  else fail(`unnamed definition: ${unnamed}`);
  writeDefinitions(svcWeb);
  taskWorkDir = svcWeb;

  // Only a recognised "stopped" counts as stopped: a manager that cannot be asked is not an answer.
  const answer = (platform, status, stdout, stderr = '') => {
    try {
      const run = (command, args) => (command === 'systemctl' && args[1] === 'show' ? shownUnit(svcHome) : { status, stdout, stderr });
      return webLib.dashboardServiceState({ ...ctxFor(platform), run }).running ? 'running' : 'stopped';
    } catch (err) { return `throws: ${err.message}`; }
  };
  const states = {
    launchdMissing: answer('darwin', 113, '', 'Could not find service "io.career-ops.web" in domain for user gui: 501'),
    launchdBroken: answer('darwin', 5, '', 'Bootstrap failed: 5: Input/output error'),
    systemdInactive: answer('linux', 3, 'inactive\n'),
    systemdNoBus: answer('linux', 1, '', 'Failed to connect to bus: No medium found'),
    systemdOdd: answer('linux', 3, 'maintenance\n'),
  };
  if (states.launchdMissing === 'stopped' && states.systemdInactive === 'stopped' && /^throws: launchctl print failed/.test(states.launchdBroken)
    && /^throws: systemctl --user is-active gave no state/.test(states.systemdNoBus) && states.systemdOdd.startsWith('throws:')) {
    pass('launchd 113 and systemd inactive read as stopped; any other failure or state throws instead of counting as stopped');
  } else fail(`service state answers: ${JSON.stringify(states)}`);
}

  {
    // Windows: the task's state is read as TaskState's number, the same in
    // every language; one that cannot be read is an error, never "stopped".
    const winRoot = join(base, 'win-checkout');
    const winWeb = join(winRoot, 'web');
    const answering = (stdout, status = 0, stderr = '') => ({ platform: 'win32', home: join(base, 'win-home'), env: {}, root: winRoot, run: () => ({ status, stdout, stderr }) });
    const running = webLib.dashboardServiceState(answering(`4\r\n${winWeb}\r\n`));
    const ready = webLib.dashboardServiceState(answering(`3\r\n${winWeb}\r\n`));
    const none = webLib.dashboardServiceState(answering('none\r\n'));
    const unreadable = [answering('', 1, 'powershell.exe not found'), answering('En cours d\'exécution\r\n')].map((ctx) => {
      try { webLib.dashboardServiceState(ctx); return 'read'; } catch (err) { return err.message; }
    });
    if (running.running && running.installed && !ready.running && ready.installed && !none.installed
      && unreadable.every((m) => /could not read the state of the task "career-ops web"/.test(m))) {
      pass('win32: the task state is read as a number (4 running, 3 ready, none absent); an unreadable state throws');
    const queued = webLib.dashboardServiceState(answering(`2\r\n${winWeb}\r\n`));
    const unitHome = join(base, 'unit-home');
    mkdirSync(join(unitHome, '.config', 'systemd', 'user'), { recursive: true });
    writeFileSync(join(unitHome, '.config', 'systemd', 'user', 'career-ops-web.service'), `[Service]\nWorkingDirectory=${winWeb}\n`);
    const linuxIn = (stdout, status) => webLib.dashboardServiceState({
      platform: 'linux', home: unitHome, env: {}, root: winRoot,
      run: (command, args) => (args[1] === 'show'
        ? { status: 0, stdout: `LoadState=loaded\nFragmentPath=/units/career-ops-web.service\nWorkingDirectory=${winWeb}\n`, stderr: '' }
        : { status, stdout, stderr: '' }),
    });
    if (queued.running && linuxIn('activating\n', 3).running && !linuxIn('inactive\n', 3).running && !linuxIn('failed\n', 3).running) {
      pass('a dashboard about to run (systemd activating between restarts, a queued Windows task) counts as running, so it is stopped and started again');
    } else fail(`about-to-run states: ${JSON.stringify({ queued, activating: linuxIn('activating\n', 3) })}`);
    // Confirming a start needs more: about to run is not running yet.
    const agentHome = join(base, 'agent-home');
    mkdirSync(join(agentHome, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(join(agentHome, 'Library', 'LaunchAgents', 'io.career-ops.web.plist'), `<dict>\n  <key>WorkingDirectory</key>\n  <string>${xmlEscape(winWeb)}</string>\n</dict>\n`);
    const launchdIn = (stdout) => webLib.dashboardServiceState({ platform: 'darwin', uid: 501, home: agentHome, env: {}, root: winRoot, run: () => ({ status: 0, stdout, stderr: '' }) });
    if (!queued.started && running.started && !linuxIn('activating\n', 3).started && linuxIn('active\n', 0).started
      && launchdIn(`io.career-ops.web = {\n\tstate = running\n\tworking directory = ${winWeb}\n}\n`).started && !launchdIn(`io.career-ops.web = {\n\tstate = not running\n\tworking directory = ${winWeb}\n}\n`).started) {
      pass('a start is confirmed only by a running state: systemd activating, a queued task or a loaded launchd job that is not running do not count');
    } else fail(`started states: ${JSON.stringify({ queued, running, activating: linuxIn('activating\n', 3), notRunning: launchdIn(`\tstate = not running\n\tworking directory = ${winWeb}\n`) })}`);
    } else fail(`win32 task state: ${JSON.stringify({ running, ready, none, unreadable })}`);
  }
  if (process.platform === 'win32') {
    // On Windows itself, through the real query: Task Scheduler's answer for a
    // task that does not exist is the one error read as "absent".
    const real = { run: (command, args) => {
      const r = spawnSync(command, args, { encoding: 'utf-8', windowsHide: true, timeout: 60_000 });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    } };
    let state;
    try { state = webLib.windowsTaskState(real, `career-ops no such task ${process.pid}`); } catch (err) { state = err.message; }
    if (state === null) pass('win32 (real PowerShell): a task that does not exist reads as absent');
    else fail(`win32 real task query for a missing task: ${JSON.stringify(state)}`);
  }
  {
    // The query itself, run by PowerShell against a stand-in Get-ScheduledTask
    // defined in front of it, so the outcome does not depend on this machine's
    // Task Scheduler: only an ObjectNotFound error reads as "no such task".
    const shell = process.platform === 'win32' ? 'powershell.exe'
      : spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', '1'], { encoding: 'utf-8', timeout: 120_000 }).status === 0 ? 'pwsh' : '';
    if (!shell) console.log('  (no PowerShell on this machine: the task query is not run against a stand-in Get-ScheduledTask)');
    else {
      const standIn = (body) => `function Get-ScheduledTask { [CmdletBinding()] param([string]$TaskName) ${body} }; `;
      const failing = (category) => standIn("$PSCmdlet.WriteError((New-Object System.Management.Automation.ErrorRecord (New-Object System.Exception 'stand-in failure'), 'StandIn', "
        + `([System.Management.Automation.ErrorCategory]::${category}), $TaskName))`);
      const found = standIn("[pscustomobject]@{ State = 4; Actions = @([pscustomobject]@{ WorkingDirectory = 'C:/co/web' }) }");
      const ask = (prefix) => {
        const run = (command, args) => {
          const r = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', prefix + args[args.length - 1]], { encoding: 'utf-8', windowsHide: true, timeout: 120_000 });
          return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '' };
        };
        try { return webLib.windowsTaskState({ run }, 'career-ops web'); } catch (err) { return `throws: ${err.message}`; }
      };
      const answers = { denied: ask(failing('PermissionDenied')), missing: ask(failing('ObjectNotFound')), running: ask(found) };
      if (/^throws: could not read the state of the task "career-ops web" \(.*stand-in failure/.test(String(answers.denied)) && answers.missing === null && answers.running === 4) {
        pass(`the task query run by ${shell}: a PermissionDenied error fails it, an ObjectNotFound error reads as absent, a task found gives its state`);
      } else fail(`task query against a stand-in (${shell}): ${JSON.stringify(answers)}`);
    }
  }
  {
    // The unit file is not under this shell's XDG_CONFIG_HOME, but the user
    // manager has the dashboard loaded from where it was installed: found
    // through systemctl, so a running one is stopped rather than missed.
    const root = join(base, 'xdg-checkout');
    const elsewhere = join(base, 'xdg-elsewhere', 'career-ops-web.service');
    const answer = (loaded) => (command, args) => {
      if (args[1] === 'show') {
        return loaded
          ? { status: 0, stdout: `LoadState=loaded\nFragmentPath=${elsewhere}\nWorkingDirectory=${join(root, 'web')}\n`, stderr: '' }
          : { status: 0, stdout: 'LoadState=not-found\nFragmentPath=\nWorkingDirectory=\n', stderr: '' };
      }
      return { status: 0, stdout: 'active\n', stderr: '' };
    };
    const ctxFor = (loaded) => ({ platform: 'linux', home: join(base, 'xdg-home'), env: { XDG_CONFIG_HOME: join(base, 'xdg-other') }, root, run: answer(loaded) });
    const found = webLib.dashboardServiceState(ctxFor(true));
    const absent = webLib.dashboardServiceState(ctxFor(false));
    if (found.installed && found.running && !absent.installed) {
      pass('systemd: a dashboard unit loaded from another config directory is found through the user manager');
    } else fail(`systemd unit elsewhere: ${JSON.stringify({ found, absent })}`);

    // A manager that cannot be asked is not an answer, even with no unit file
    // in sight: the update defers. No systemd at all is a real absence.
    const ask = (shown) => {
      try {
        const state = webLib.dashboardServiceState({ ...ctxFor(true), run: (command, args) => (args[1] === 'show' ? shown : { status: 0, stdout: 'active\n', stderr: '' }) });
        return state.installed ? 'installed' : 'absent';
      } catch (err) { return `throws: ${err.message}`; }
    };
    const lookups = {
      noBus: ask({ status: 1, stdout: '', stderr: 'Failed to connect to bus: $DBUS_SESSION_BUS_ADDRESS and $XDG_RUNTIME_DIR not defined' }),
      timedOut: ask({ status: 1, stdout: '', stderr: 'systemctl did not finish within 20s' }),
      oddState: ask({ status: 0, stdout: 'LoadState=error\nFragmentPath=\nWorkingDirectory=\n', stderr: '' }),
      noSystemctl: ask({ status: 1, stdout: '', stderr: 'spawnSync systemctl ENOENT', missing: true }),
      noSystemd: ask({ status: 1, stdout: '', stderr: 'System has not been booted with systemd as init system (PID 1). Can\'t operate.' }),
    };
    if (['noBus', 'timedOut', 'oddState'].every((k) => /^throws: the systemd user manager did not say whether/.test(lookups[k]))
      && lookups.noSystemctl === 'absent' && lookups.noSystemd === 'absent') {
      pass('systemd: a lookup that fails or times out defers instead of reading as "not installed"; no systemd at all is not installed');
    } else fail(`systemd lookups: ${JSON.stringify(lookups)}`);

    // A unit file under this shell's XDG_CONFIG_HOME names this checkout, but
    // the manager has the same unit loaded from another checkout: the manager's
    // registration is the one acted on, so it is left alone.
    const shellUnit = join(base, 'xdg-other', 'systemd', 'user', 'career-ops-web.service');
    mkdirSync(dirname(shellUnit), { recursive: true });
    writeFileSync(shellUnit, `[Service]\nWorkingDirectory=${join(root, 'web')}\n`);
    const otherRun = join(base, 'xdg-other-checkout', 'web');
    const calls = [];
    const managerOther = {
      ...ctxFor(true),
      run: (command, args) => {
        calls.push(args[1]);
        return args[1] === 'show'
          ? { status: 0, stdout: `LoadState=loaded\nFragmentPath=${elsewhere}\nWorkingDirectory=${otherRun}\n`, stderr: '' }
          : { status: 0, stdout: 'active\n', stderr: '' };
      },
    };
    const seenOther = webLib.dashboardServiceState(managerOther);
    const startOther = (() => { try { webLib.startDashboardService(managerOther); return 'started'; } catch (err) { return err.message; } })();
    if (seenOther.installed && !seenOther.running && seenOther.detail.includes(otherRun) && /was not started/.test(startOther)
      && !calls.some((verb) => verb === 'stop' || verb === 'start')) {
      pass('systemd: the manager\'s loaded unit decides whose dashboard it is, not a unit file in this shell\'s config directory');
    } else fail(`manager registration over shell file: ${JSON.stringify({ seenOther, startOther, calls })}`);
  }
  {
    // Where the installed scan job keeps its store, from its own definition.
    const home = join(base, 'scan-home');
    mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    const plist = join(home, 'Library', 'LaunchAgents', 'io.career-ops.scheduled-scan.plist');
    writeFileSync(plist, "<string>cd '/repo' &amp;&amp; touch '/elsewhere/A&amp;B/scheduled-jobs.json.tick' &amp;&amp; CAREER_OPS_ROOT='/elsewhere/A&amp;B' 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string>");
    const mac = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    writeFileSync(plist, '<string>a command the installer never wrote</string>');
    const macOdd = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    const macNone = webLib.scheduledScanJob({ platform: 'darwin', home: join(base, 'no-such-home'), env: {}, run: () => ({ status: 1 }) });
    const cron = (status, stdout, stderr = '') => webLib.scheduledScanJob({ platform: 'linux', home, env: {}, run: (c) => (c === 'crontab' ? { status, stdout, stderr } : { status: 1 }) });
    const linux = cron(0, "0 * * * * other\n*/15 * * * * cd '/r' && touch '/data/50\\%/scheduled-jobs.json.tick' && CAREER_OPS_DATA_DIR='/data/50\\%' 'node' 'web/scripts/scheduled-jobs-runner.mjs' # career-ops recurring scan\n");
    const linuxNone = cron(1, '', 'no crontab for user');
    const linuxOther = cron(0, '0 * * * * something else\n');
    const linuxBroken = cron(1, '', 'crontab: cannot open /var/spool/cron: Permission denied');
    const absolute = join(base, 'win-store', 'jobs.json');
    const winCtx = (stdout, status = 0, root = ROOT) => ({
      platform: 'win32', home, root, env: {}, execPath: process.execPath,
      run: (command, args, opts = {}) => {
        if (command === 'powershell.exe') return { status, stdout, stderr: status ? 'access denied' : '' };
        const r = spawnSync(command, args, { encoding: 'utf-8', env: opts.env });
        return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '' };
      },
    });
    // Resolving the Windows job's store loads only core code (path-resolver),
    // never web/: recover-web needs it while web/ may be moved aside mid-swap.
    const win = webLib.scheduledScanJob(winCtx(`"C:\\r\\web\\scripts\\scheduled-jobs-task.mjs" "--env" "CAREER_OPS_ROOT=" "--env" "CAREER_OPS_DATA_DIR=" "--env" "CAREER_OPS_SCHEDULED_JOBS_PATH=${absolute}" "--log" "C:\\x.log"\r\n`));
    const coreOnly = join(base, 'core-only-checkout');
    const coreData = join(base, 'core-only-data');
    mkdirSync(coreOnly, { recursive: true });
    mkdirSync(coreData, { recursive: true });
    cpSync(join(ROOT, 'path-resolver.mjs'), join(coreOnly, 'path-resolver.mjs'));
    const noWeb = webLib.scheduledScanJob(winCtx(`"C:\\r\\web\\scripts\\scheduled-jobs-task.mjs" "--env" "CAREER_OPS_ROOT=${coreData}" "--env" "CAREER_OPS_DATA_DIR=" "--env" "CAREER_OPS_SCHEDULED_JOBS_PATH=jobs/s.json" "--log" "C:\\x.log"\r\n`, 0, coreOnly));
    if (!existsSync(join(coreOnly, 'web')) && noWeb.store === join(coreData, 'jobs', 's.json')) {
      pass('Windows scan store: resolved with web/ missing (the data root from path-resolver, a relative store under it)');
    } else fail(`scan store without web/: ${JSON.stringify(noWeb)}`);
    const winNone = webLib.scheduledScanJob(winCtx('none\r\n'));
    const winBroken = webLib.scheduledScanJob(winCtx('', 1));
    const winOld = webLib.scheduledScanJob(winCtx('"C:\\r\\web\\scripts\\scheduled-jobs-task.mjs" "--log" "C:\\x.log"\r\n'));
    const ok = mac.store === '/elsewhere/A&B/scheduled-jobs.json' && 'error' in macOdd && !macNone.installed
      && linux.store === '/data/50%/scheduled-jobs.json' && !linuxNone.installed && !linuxOther.installed && 'error' in linuxBroken
      && win.store === absolute && !winNone.installed && 'error' in winBroken && 'error' in winOld;
    // The path variables the runner is started with: the command's pins, over
    // what the scheduler hands it (crontab lines above the job, where a later
    // one replaces an earlier one and a line below the job does not count; a
    // plist's EnvironmentVariables).
    const cronJob = "*/15 * * * * cd '/r' && touch '/data/scheduled-jobs.json.tick' && CAREER_OPS_SCHEDULED_JOBS_PATH='pinned.json' 'node' 'web/scripts/scheduled-jobs-runner.mjs' # career-ops recurring scan";
    const inherited = cron(0, [
      'SHELL=/bin/sh', 'CAREER_OPS_DATA_DIR=/first', 'CAREER_OPS_DATA_DIR = "/with space/data" ', "CAREER_OPS_ROOT='/root one'",
      'CAREER_OPS_SCHEDULED_JOBS_PATH=inherited.json', 'NOT_CAREER_OPS_DATA_DIR=/x', cronJob, 'CAREER_OPS_DATA_DIR=/after-the-job', '',
    ].join('\n'));
    writeFileSync(plist, "<dict><key>EnvironmentVariables</key><dict><key>CAREER_OPS_DATA_DIR</key><string>/plist/A&amp;B</string><key>CAREER_OPS_ROOT</key><string>/plist/root</string></dict>"
      + "<string>cd '/repo' &amp;&amp; touch '/elsewhere/scheduled-jobs.json.tick' &amp;&amp; CAREER_OPS_ROOT='/pinned/root' 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string></dict>");
    const macInherited = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    const sameEnv = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b).sort());
    // Only what launchd reads counts: a key in a comment or in another
    // dictionary is not handed to the job, and a command left in a comment is
    // not the job's.
    writeFileSync(plist, "<dict><!-- <string>cd '/old' &amp;&amp; touch '/commented/scheduled-jobs.json.tick' &amp;&amp; 'node' 'x'</string>\n<key>EnvironmentVariables</key><dict><key>CAREER_OPS_DATA_DIR</key><string>/commented</string></dict> -->"
      + "<key>Other</key><dict><key>CAREER_OPS_ROOT</key><string>/unrelated</string></dict>"
      + "<key>EnvironmentVariables</key>\n<dict><!-- <key>CAREER_OPS_SCHEDULED_JOBS_PATH</key><string>commented.json</string> --><key>PATH</key><string>/bin</string><key>CAREER_OPS_DATA_DIR</key><string>/real</string></dict>"
      + "<key>After</key><dict><key>CAREER_OPS_SCHEDULED_JOBS_PATH</key><string>after.json</string></dict>"
      + "<string>cd '/repo' &amp;&amp; touch '/real/scheduled-jobs.json.tick' &amp;&amp; 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string></dict>");
    const macScoped = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    writeFileSync(plist, "<dict><key>Other</key><dict><key>CAREER_OPS_DATA_DIR</key><string>/unrelated</string></dict>"
      + "<string>cd '/repo' &amp;&amp; touch '/real/scheduled-jobs.json.tick' &amp;&amp; 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string></dict>");
    const macNoEnv = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    // Only the root dictionary's EnvironmentVariables is the job's: one nested
    // in another dictionary or in an array, before or after it, is not, and
    // neither is one nested with no root one at all.
    const scanString = "<string>cd '/repo' &amp;&amp; touch '/real/scheduled-jobs.json.tick' &amp;&amp; 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string>";
    const nestedEnv = (value) => `<key>EnvironmentVariables</key><dict><key>CAREER_OPS_DATA_DIR</key><string>${value}</string></dict>`;
    const nestedBefore = `<key>Other</key><dict>${nestedEnv('/nested')}</dict><key>List</key><array><dict>${nestedEnv('/in-array')}</dict><dict/></array>`;
    writeFileSync(plist, `<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n${nestedBefore}<key>Label</key><string>x</string>\n<key>EnvironmentVariables</key>\n<dict>\n<key>CAREER_OPS_DATA_DIR</key>\n<string>/root-level</string>\n</dict>\n<key>After</key><dict>${nestedEnv('/after')}</dict><key>ProgramArguments</key><array>${scanString}</array></dict>\n</plist>`);
    const macDepth = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    writeFileSync(plist, `<plist><dict>${nestedBefore}<key>EnvironmentVariables</key><dict/><key>ProgramArguments</key><array>${scanString}</array></dict></plist>`);
    const macNestedOnly = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    // A comment that never ends hides everything after it, as it does for launchd.
    writeFileSync(plist, `<plist><dict><key>ProgramArguments</key><array>${scanString}</array><!-- <key>EnvironmentVariables</key><dict><key>CAREER_OPS_DATA_DIR</key><string>/unclosed</string></dict></dict></plist>`);
    const macUnclosed = webLib.scheduledScanJob({ platform: 'darwin', home, env: {}, run: () => ({ status: 1 }) });
    if (macScoped.store === '/real/scheduled-jobs.json' && sameEnv(macScoped.runs?.env, { CAREER_OPS_DATA_DIR: '/real' }) && sameEnv(macNoEnv.runs?.env, {})
      && sameEnv(macDepth.runs?.env, { CAREER_OPS_DATA_DIR: '/root-level' }) && sameEnv(macNestedOnly.runs?.env, {})
      && macUnclosed.store === '/real/scheduled-jobs.json' && sameEnv(macUnclosed.runs?.env, {})) {
      pass('plist path variables: read from the root dictionary\'s EnvironmentVariables only, never from a comment, another dictionary or a nested one');
    } else fail(`plist variable scope: ${JSON.stringify({ macScoped, macNoEnv, macDepth, macNestedOnly, macUnclosed })}`);
    if (sameEnv(inherited.runs?.env, { CAREER_OPS_DATA_DIR: '/with space/data', CAREER_OPS_ROOT: '/root one', CAREER_OPS_SCHEDULED_JOBS_PATH: 'pinned.json' }) && inherited.runs.root === '/r'
      && sameEnv(macInherited.runs?.env, { CAREER_OPS_DATA_DIR: '/plist/A&B', CAREER_OPS_ROOT: '/pinned/root' })
      && sameEnv(linux.runs?.env, { CAREER_OPS_DATA_DIR: '/data/50%' }) && sameEnv(mac.runs?.env, { CAREER_OPS_ROOT: '/elsewhere/A&B' })) {
      pass('the path variables a scan runner starts with: the command\'s pins, over crontab lines above the job or the plist\'s EnvironmentVariables');
    } else fail(`scan runner path variables: ${JSON.stringify({ inherited: inherited.runs, macInherited: macInherited.runs, linux: linux.runs, mac: mac.runs })}`);
    if (ok) pass('the scan job\'s store is read from its launchd plist, crontab line or task arguments; one that cannot be read is reported, not guessed');
    else fail(`scan job store: ${JSON.stringify({ mac, macOdd, macNone, linux, linuxNone, linuxOther, linuxBroken, win, winNone, winBroken, winOld })}`);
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
      root: ${JSON.stringify(repo)}, dataRoot: ${JSON.stringify(repo)},
      env: { ...${JSON.stringify(gitEnv)}, ...(process.env.CO_TEST_GIT_INDEX_FILE ? { GIT_INDEX_FILE: process.env.CO_TEST_GIT_INDEX_FILE } : {}) },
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
    const realWrite = fs.writeFileSync;
    // Where the kill landed, written just before it, so a test checks that it
    // stopped at the step it names and not at a neighbouring one.
    const reached = (what) => realWrite(${JSON.stringify(join(base, 'crash-reached.json'))}, JSON.stringify(what));
    fs.renameSync = function (from, to) {
      renames++;
      if (point.rename === renames) {
        reached({ rename: renames, from: String(from), to: String(to) });
        process.kill(process.pid, 'SIGKILL');
      }
      const out = realRename.apply(this, arguments);
      // Killed just after a rename onto a file of this name (the new index
      // taking index.lock's place, say).
      if (point.afterRenameTo && require('path').basename(String(to)) === point.afterRenameTo) {
        reached({ renamedTo: point.afterRenameTo, from: String(from) });
        process.kill(process.pid, 'SIGKILL');
      }
      return out;
    };
    // Killed at the index lock's link: just before it (the run's own name for
    // the file recorded, no index.lock yet) or just after (index.lock held).
    const realLink = fs.linkSync;
    const realOpen = fs.openSync;
    fs.openSync = function (path, flags) {
      const out = realOpen.apply(this, arguments);
      if (point.afterOpen && flags === 'wx' && require('path').basename(String(path)) === point.afterOpen) {
        reached({ opened: point.afterOpen });
        process.kill(process.pid, 'SIGKILL');
      }
      return out;
    };
    fs.linkSync = function (from, to) {
      const lock = require('path').basename(String(to)) === 'index.lock';
      // A filesystem without hard links: the lock is then created in place.
      if (lock && point.noLinks) throw Object.assign(new Error('ENOTSUP: operation not supported, link'), { code: 'ENOTSUP' });
      if (lock && point.link === 'before') { reached({ link: 'before', from: String(from) }); process.kill(process.pid, 'SIGKILL'); }
      const out = realLink.apply(this, arguments);
      if (lock && point.link === 'after') { reached({ link: 'after', from: String(from) }); process.kill(process.pid, 'SIGKILL'); }
      return out;
    };
    syncBuiltinESMExports();
    import(${JSON.stringify(pathToFileURL(join(base, 'crash-ctx.mjs')).href)}).then(async ({ ctx, webLib }) => {
      if (point.afterGit) {
        for (const key of ['git', 'gitEnv']) {
          const real = ctx[key];
          ctx[key] = (...all) => {
            const out = real(...all);
            const args = key === 'gitEnv' ? all.slice(1) : all;
            if (args[0] === point.afterGit) {
              reached({ git: args[0] });
              process.kill(process.pid, 'SIGKILL');
            }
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
  const reachedFile = join(base, 'crash-reached.json');
  // Whether this fixture's filesystem makes hard links: the update proves its
  // index lock by one, and takes the lock in place where it cannot.
  const hardLinks = (() => {
    const [a, b] = [join(repo, '.git', 'link-probe-a'), join(repo, '.git', 'link-probe-b')];
    try {
      writeFileSync(a, '');
      fsCjs.linkSync(a, b);
      return true;
    } catch {
      return false;
    } finally {
      rmSync(a, { force: true });
      rmSync(b, { force: true });
    }
  })();
  const indexLock = join(repo, '.git', 'index.lock');
  const ownNames = () => readdirSync(join(repo, '.git')).filter((name) => name.startsWith('career-ops-index-lock-'));
  const unresolved = (r) => /index\.lock exists and cannot be shown to be the lock the interrupted update held/.test(r.error) && /Nothing else was changed/.test(r.error);
  // Without hard links, a run killed while it holds the lock leaves an
  // index.lock that recovery will not remove (that refusal has its own cases
  // below). A case about anything else removes it by hand first, as its
  // message tells the user to, so recovery and the next seed() can use git.
  const settleInPlaceLock = () => { if (!hardLinks) rmSync(indexLock, { force: true }); };
  // An update killed right after its new index took index.lock's place: the
  // marker says the kill landed there, and not on some later failure.
  const crashAtIndexRename = () => {
    rmSync(reachedFile, { force: true });
    const crash = spawnSync(process.execPath, ['-e', crashScript({ afterRenameTo: 'index' })], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
    let landed = null;
    try { landed = JSON.parse(read(reachedFile)); } catch { /* not reached */ }
    rmSync(reachedFile, { force: true });
    if (crash.status === 0 || landed?.renamedTo !== 'index' || !/index\.lock$/.test(landed.from || '')) {
      throw new Error(`the update was not killed at the index rename: ${JSON.stringify({ status: crash.status, landed })} ${crash.stderr.slice(-300)}`);
    }
    return crash;
  };
  const sep = '[\\\\/]';
  const points = [
    // The second carried entry, moving into the staged tree.
    { label: 'while carrying local files into the new tree', point: { rename: journalRenamesBefore('carrying') + 2 },
      at: (r) => new RegExp(`${sep}stage${sep}`).test(r.to) },
    // The second swap rename: web/ is already in previous/, the staged tree not yet in place.
    { label: 'between the two renames of the swap', point: { rename: journalRenamesBefore('swapping') + 2 + 2 },
      at: (r) => new RegExp(`${sep}stage${sep}web$`).test(r.from) && new RegExp(`${sep}web$`).test(r.to) },
    { label: 'right after HEAD moved to the web/ commit, before it was recorded', point: { afterGit: 'update-ref' },
      at: (r) => r.git === 'update-ref' },
  ];
  for (const { label, point, at } of points) {
    seed();
    rmSync(reachedFile, { force: true });
    const child = spawnSync(process.execPath, ['-e', crashScript(point)], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
    settleInPlaceLock();
    let landed = null;
    try { landed = JSON.parse(read(reachedFile)); } catch { /* not reached */ }
    const killed = child.status !== 0 && webLib.readWebJournal(ctx) !== null && landed !== null && at(landed);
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
      fail(`killed ${label}: killed=${killed} landed=${JSON.stringify(landed)} ${JSON.stringify(result)} head=${git(repo, 'rev-parse', 'HEAD') === v1Sha} disk=${JSON.stringify(disk)} untracked=${JSON.stringify(untracked)} ${child.stderr.slice(-300)}`);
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
  writeFileSync(join(withPlist, 'Library', 'LaunchAgents', 'io.career-ops.web.plist'),
    `<dict><key>WorkingDirectory</key><string>${xmlEscape(join(repo, 'web'))}</string></dict>\n`);
  const withoutPlist = join(base, 'tx-home-empty');
  mkdirSync(withoutPlist, { recursive: true });
  const scanJobQuery = (command, args) => command === 'launchctl' && args[0] === 'print' && String(args[1]).endsWith('/io.career-ops.scheduled-scan');
  // The data root path-resolver gives a scan runner started with `env` (the
  // fixture checkout holds no core files): what the job pins, else what the
  // checkout's own `.career-ops-data` marker names (`markerRoot`, when a test
  // sets one), else the checkout. `resolverFails` stands for a resolver that
  // cannot be run.
  let markerRoot = '';
  let resolverFails = false;
  const resolverAnswer = (opts) => (resolverFails
    ? { status: 1, stdout: '', stderr: 'Cannot find module path-resolver.mjs' }
    : { status: 0, stdout: opts?.env?.CAREER_OPS_ROOT || opts?.env?.CAREER_OPS_DATA_DIR || markerRoot || repo, stderr: '' });
  // What launchd prints for this checkout's dashboard job, loaded and running:
  // the folder it runs in is how the updater knows the job is this checkout's.
  const loadedHere = `\tstate = running\n\tworking directory = ${join(repo, 'web')}\n`;
  // For txn's `prepare`: run `fn` once web/ has been listed for the second
  // time, just before the carry, so what it writes is in neither listing. The
  // plan reads the declared paths last, once per listing.
  const afterSecondListing = (fn) => (c) => {
    const declared = c.userPaths;
    let listings = 0;
    c.userPaths = () => {
      if (++listings === 2) fn();
      return declared();
    };
  };
  const txn = async ({ service = null, npmFail = '', startFail = false, duringNpm = null, scanPlist = null, hookRun = true, env = gitEnv, onStop = null, prepare = null } = {}) => {
    const warnings = [];
    const c = webLib.createWebUpdateContext({
      root: repo, dataRoot: repo, env, locallyModified: () => [],
      installTimeoutMs: 60_000, buildTimeoutMs: 60_000, lockWaitMs: 100, log: () => {}, warn: (line) => warnings.push(line),
    });
    const events = [];
    let state = service;
    const home = service ? withPlist : withoutPlist;
    const scanPlistPath = join(home, 'Library', 'LaunchAgents', 'io.career-ops.scheduled-scan.plist');
    if (scanPlist !== null) {
      mkdirSync(dirname(scanPlistPath), { recursive: true });
      writeFileSync(scanPlistPath, scanPlist);
    }
    Object.assign(c, { platform: 'darwin', uid: 501, home, sleep: () => {} });
    if (!hookRun) c.gitHookRunSupported = () => false;
    c.run = (command, args, opts) => {
      // launchd has no scheduled-scan job loaded unless a test says so; the
      // events are the dashboard's.
      if (scanJobQuery(command, args)) return { status: 113, stdout: '', stderr: 'Could not find service' };
      if (command === c.execPath) return resolverAnswer(opts);
      events.push(`${command} ${args[0]}`);
      if (args[0] === 'print') return state === 'running' ? { status: 0, stdout: loadedHere, stderr: '' } : { status: 113, stdout: '', stderr: 'not found' };
      if (args[0] === 'bootout') { state = 'stopped'; if (onStop) onStop(); return { status: 0, stdout: '', stderr: '' }; }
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
    if (prepare) prepare(c);
    const result = await webLib.updateWebComponent(c, { source: target, label: 'test', message: () => 'chore: auto-update system files to v0: web/ 1.0.0 -> 2.0.0' });
    rmSync(scanPlistPath, { force: true });
    if (scanPlist !== null && readdirSync(join(home, 'Library', 'LaunchAgents')).length === 0) rmSync(join(home, 'Library'), { recursive: true, force: true });
    return { result, events, state: () => state, warnings };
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
    if (updatedTo(result) && JSON.stringify(events) === JSON.stringify(['launchctl print', 'launchctl bootout', 'npm ci', 'npm run', 'launchctl bootstrap', 'launchctl print']) && state() === 'running') {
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
    if (updatedTo(result) && events.filter((e) => e.startsWith('launchctl')).every((e) => e === 'launchctl print') && readdirSync(withoutPlist).length === 0) {
      pass('no service configured: the manager is only asked whether it has the job loaded, nothing is installed, stopped or started');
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
      && events.lastIndexOf('launchctl bootstrap') > events.lastIndexOf('launchctl bootout') && state() === 'running' && !existsSync(join(webLib.webUpdateDir(ctx), result.run || 'none'))) {
      pass('npm ci fails: commit undone, previous tree back with its node_modules, service started again on it');
    } else fail(`failed install: ${JSON.stringify({ result, events })}`);
  }
  {
    // The plan is made before the waits (the scan locks, the stop). A file
    // written to web/ during them is in none of its lists, so web/ is read
    // again before anything is carried: the file goes into the new tree, which
    // is then built and started with it, instead of staying behind in the run
    // folder.
    seed();
    const { result, state, warnings } = await txn({ service: 'running', onStop: () => write('web/late.local.md', 'written during the stop\n') });
    if (result.status === 'updated' && repoWeb() === targetWeb && repoDiskIs(targetWeb, ['web/notes.md', 'web/late.local.md'])
      && read(join(repo, 'web', 'late.local.md')) === 'written during the stop\n' && result.carried.includes('late.local.md')
      && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && state() === 'running'
      && !warnings.some((w) => /^Kept /.test(w)) && readdirSync(webLib.webUpdateDir(ctx)).every((name) => !name.startsWith('run-'))) {
      pass('a file written to web/ while the dashboard was being stopped: carried into the new web/ like the ones the plan saw');
    } else fail(`file written during the stop: ${JSON.stringify({ result, warnings })}`);
    // An edit to a tracked file made in that time is one the plan would have
    // refused: the run is undone with nothing moved, and the edit stays.
    seed();
    const edited = await txn({ service: 'running', onStop: () => write('web/src/a.ts', 'edited during the stop\n') });
    if (edited.result.status === 'rolled-back' && /web\/ changed while the update was starting \(1 file\(s\) under web\/ have local changes\)/.test(edited.result.reason)
      && read(join(repo, 'web', 'src', 'a.ts')) === 'edited during the stop\n' && repoHead() === v1Sha
      && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && read(join(repo, 'web', 'node_modules', '.installed')) === '1.0.0'
      && edited.state() === 'running' && !edited.events.some((e) => e.startsWith('npm')) && webLib.readWebJournal(ctx) === null) {
      pass('a tracked file edited while the dashboard was being stopped: the update is undone before anything moves, the edit kept and the dashboard started again');
    } else fail(`tracked edit during the stop: ${JSON.stringify({ result: edited.result, events: edited.events })}`);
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
    if (result.status === 'deferred' && /scheduled scan is running/.test(result.reason) && untouched() && !events.some((e) => /bootout/.test(e))) {
      pass('a running scheduled scan: deferred before anything is stopped or moved');
    } else fail(`scheduled scan: ${JSON.stringify({ result, events })}`);
  }  {
    // The scan job was installed from a shell with another data directory:
    // its store is not the one this process resolves. Its lock is the one a
    // running scan holds, so that is the one that must be found and held.
    seed();
    const { tryAcquireDirLockSync, releaseOrWarn } = await import(pathToFileURL(join(ROOT, 'lib', 'dir-lock.mjs')).href);
    const elsewhere = join(base, 'other-data-root', 'data');
    mkdirSync(elsewhere, { recursive: true });
    const plistFor = (store) => `<string>cd '${repo}' &amp;&amp; touch '${store}.tick' &amp;&amp; CAREER_OPS_DATA_DIR='${dirname(elsewhere)}' 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string>`;
    const jobStore = join(elsewhere, 'scheduled-jobs.json');
    const lock = tryAcquireDirLockSync(`${jobStore}.runner.lock`, { staleMs: 60_000, owner: { holder: 'scan' } });
    const busy = await txn({ service: 'running', scanPlist: plistFor(jobStore) });
    if (lock) releaseOrWarn(lock);
    if (busy.result.status === 'deferred' && /scheduled scan is running/.test(busy.result.reason) && untouched() && busy.events.length === 0) {
      pass('a scan running on the store its job was installed with (another data directory): found and deferred to');
    } else fail(`scan on another store: ${JSON.stringify(busy)}`);

    seed();
    const free = await txn({ scanPlist: plistFor(jobStore) });
    if (updatedTo(free.result) && !existsSync(`${jobStore}.runner.lock`)) pass('that store idle: both runner locks are held for the swap and released after');
    else fail(`idle other store: ${JSON.stringify(free.result)}`);

    // The scan installer puts the job on another store while the update waits
    // for the first store's lock. The locks asked for at the start no longer
    // cover a tick, so the job is read again once they are held: a scan
    // running on the new store defers the update, and an idle one has its
    // lock held for the swap along with the old store's (a tick started
    // before the job moved may still be on its way to that one).
    const movedStore = join(base, 'moved-data-root', 'data', 'scheduled-jobs.json');
    mkdirSync(dirname(movedStore), { recursive: true });
    const reinstalled = async (scanOnNewStore) => {
      seed();
      const first = tryAcquireDirLockSync(`${jobStore}.runner.lock`, { staleMs: 60_000, owner: { holder: 'scan' } });
      let second = null;
      let moved = false;
      let during = null;
      const out = await txn({
        scanPlist: plistFor(jobStore),
        duringNpm: () => { during = during || { old: existsSync(`${jobStore}.runner.lock`), moved: existsSync(`${movedStore}.runner.lock`) }; },
        prepare: (c) => {
          c.sleep = () => {
            if (moved) return;
            moved = true;
            writeFileSync(join(c.home, 'Library', 'LaunchAgents', 'io.career-ops.scheduled-scan.plist'), plistFor(movedStore));
            if (scanOnNewStore) second = tryAcquireDirLockSync(`${movedStore}.runner.lock`, { staleMs: 60_000, owner: { holder: 'scan' } });
            releaseOrWarn(first);
          };
        },
      });
      if (!moved) releaseOrWarn(first);
      if (second) releaseOrWarn(second);
      return { ...out, moved, during, left: existsSync(`${jobStore}.runner.lock`) || existsSync(`${movedStore}.runner.lock`) };
    };
    const scanning = await reinstalled(true);
    if (scanning.moved && scanning.result.status === 'deferred' && /scheduled scan is running/.test(scanning.result.reason) && untouched() && !scanning.left) {
      pass('the scan job installed again on another store while the update waited, a scan running there: seen once the first locks were held, and deferred to');
    } else fail(`scan job moved, scan running: ${JSON.stringify({ moved: scanning.moved, result: scanning.result, left: scanning.left })}`);
    const idle = await reinstalled(false);
    if (idle.moved && updatedTo(idle.result) && idle.during?.moved === true && idle.during.old === true && !idle.left) {
      pass('the scan job installed again on an idle store while the update waited: the new store\'s lock and the first store\'s are both held for the swap, and released after');
    } else fail(`scan job moved, idle: ${JSON.stringify({ moved: idle.moved, result: idle.result, during: idle.during, left: idle.left })}`);

    // An interrupted scan install: the plist names one store, and the job
    // launchd still has loaded ticks on another. That store's lock is taken
    // too, read from the command launchd reports for the loaded job.
    const loadedStore = join(base, 'loaded-data-root', 'data', 'scheduled-jobs.json');
    mkdirSync(dirname(loadedStore), { recursive: true });
    const withLoadedJob = (c) => {
      const answering = c.run;
      c.run = (command, args, opts) => {
        const out = answering(command, args, opts);
        if (command !== 'launchctl' || args[0] !== 'print' || !String(args[1]).endsWith('/io.career-ops.scheduled-scan')) return out;
        return { status: 0, stdout: `\tstate = waiting\n\targuments = {\n\t\t/bin/sh\n\t\t-c\n\t\tcd '${repo}' && touch '${loadedStore}.tick' && 'node' 'web/scripts/scheduled-jobs-runner.mjs'\n\t}\n`, stderr: '' };
      };
    };
    seed();
    const loadedLock = tryAcquireDirLockSync(`${loadedStore}.runner.lock`, { staleMs: 60_000, owner: { holder: 'scan' } });
    const loadedBusy = await txn({ scanPlist: plistFor(jobStore), prepare: withLoadedJob });
    if (loadedLock) releaseOrWarn(loadedLock);
    const loadedBusyOk = loadedBusy.result.status === 'deferred' && /scheduled scan is running/.test(loadedBusy.result.reason) && untouched();
    seed();
    let heldDuring = null;
    const loadedIdle = await txn({
      scanPlist: plistFor(jobStore),
      prepare: withLoadedJob,
      duringNpm: () => { heldDuring = heldDuring || { plist: existsSync(`${jobStore}.runner.lock`), loaded: existsSync(`${loadedStore}.runner.lock`) }; },
    });
    if (loadedBusyOk && updatedTo(loadedIdle.result) && heldDuring?.plist === true && heldDuring.loaded === true
      && !existsSync(`${jobStore}.runner.lock`) && !existsSync(`${loadedStore}.runner.lock`)) {
      pass('darwin: a loaded scan job on another store than its plist names (an interrupted install): that store\'s lock is taken too, and a scan running there defers the update');
    } else fail(`loaded scan job on another store: ${JSON.stringify({ busy: loadedBusy.result, idle: loadedIdle.result, heldDuring })}`);

    // The job was installed with no data root pinned into its command: its
    // tick file names the store resolved then, but the runner resolves its
    // store again on every start. With the checkout's `.career-ops-data`
    // marker changed since, a tick runs on a third store, which neither the
    // tick's lock nor this process's own covers. That store's lock is taken
    // too.
    const unpinned = (store, root = repo) => `<string>cd '${root}' &amp;&amp; touch '${store}.tick' &amp;&amp; 'node' 'web/scripts/scheduled-jobs-runner.mjs'</string>`;
    const markerData = join(base, 'marker-data-root');
    const markerStore = join(markerData, 'data', 'scheduled-jobs.json');
    mkdirSync(dirname(markerStore), { recursive: true });
    let live;
    try {
      markerRoot = markerData;
      seed();
      const scan = tryAcquireDirLockSync(`${markerStore}.runner.lock`, { staleMs: 60_000, owner: { holder: 'scan' } });
      const busyNow = await txn({ service: 'running', scanPlist: unpinned(jobStore) });
      if (scan) releaseOrWarn(scan);
      const busyOk = busyNow.result.status === 'deferred' && /scheduled scan is running/.test(busyNow.result.reason) && untouched() && busyNow.events.length === 0;
      seed();
      let held = null;
      const idleNow = await txn({
        scanPlist: unpinned(jobStore),
        duringNpm: () => { held = held || { tick: existsSync(`${jobStore}.runner.lock`), now: existsSync(`${markerStore}.runner.lock`) }; },
      });
      const idleOk = updatedTo(idleNow.result) && held?.tick === true && held.now === true && !existsSync(`${jobStore}.runner.lock`) && !existsSync(`${markerStore}.runner.lock`);
      // The store cannot be resolved: not assumed to be the tick's.
      seed();
      resolverFails = true;
      const unresolved = await txn({ service: 'running', scanPlist: unpinned(jobStore) });
      const unresolvedOk = unresolved.result.status === 'deferred' && /store its runner would use now could not be resolved/.test(unresolved.result.reason) && untouched() && unresolved.events.length === 0;
      // Another checkout's job runs that checkout's web/: nothing to resolve here.
      seed();
      const foreign = await txn({ scanPlist: unpinned(jobStore, join(base, 'other-checkout')) });
      live = { busyOk, idleOk, unresolvedOk, foreignOk: updatedTo(foreign.result), busy: busyNow.result, idle: idleNow.result, held, unresolved: unresolved.result, foreign: foreign.result };
    } finally {
      markerRoot = '';
      resolverFails = false;
    }
    if (live.busyOk && live.idleOk && live.unresolvedOk && live.foreignOk) {
      pass('a scan job with no data root pinned: the store its runner would resolve now is locked too (a scan running there defers), one that cannot be resolved defers, and another checkout\'s job is not resolved here');
    } else fail(`scan runner's store now: ${JSON.stringify(live)}`);

    // A path variable the scheduler hands the runner, not pinned in the
    // command (here the loaded job's environment, as launchd reports it): the
    // runner's store is resolved with it, and locked.
    const inheritedData = join(base, 'inherited-data-root');
    const inheritedStore = join(inheritedData, 'data', 'scheduled-jobs.json');
    mkdirSync(dirname(inheritedStore), { recursive: true });
    seed();
    let inheritedHeld = null;
    const withInherited = await txn({
      prepare: (c) => {
        const answering = c.run;
        c.run = (command, args, opts) => (scanJobQuery(command, args)
          ? { status: 0, stdout: `\tstate = waiting\n\targuments = {\n\t\t/bin/sh\n\t\t-c\n\t\tcd '${repo}' && touch '${jobStore}.tick' && 'node' 'web/scripts/scheduled-jobs-runner.mjs'\n\t}\n\n\tinherited environment = {\n\t\tCAREER_OPS_DATA_DIR => ${inheritedData}\n\t}\n`, stderr: '' }
          : answering(command, args, opts));
      },
      duringNpm: () => { inheritedHeld = inheritedHeld ?? existsSync(`${inheritedStore}.runner.lock`); },
    });
    if (updatedTo(withInherited.result) && inheritedHeld === true && !existsSync(`${inheritedStore}.runner.lock`)) {
      pass('a path variable the scheduler hands the scan runner (not pinned in its command): the store it gives is the one resolved and locked');
    } else fail(`inherited path variable: ${JSON.stringify({ result: withInherited.result, inheritedHeld })}`);

    // What launchd has loaded cannot be told (the query fails, or the loaded
    // job's command names no store): not read as "no scan job". The update
    // defers and recovery refuses, before anything is stopped or moved.
    const scanAnswer = (answer) => (c) => {
      const answering = c.run;
      c.run = (command, args, opts) => (scanJobQuery(command, args) ? answer : answering(command, args, opts));
    };
    const timedOut = { status: 1, stdout: '', stderr: 'launchctl did not finish within 180s' };
    const noStore = { status: 0, stdout: '\tstate = waiting\n\targuments = {\n\t\t/bin/sh\n\t\t-c\n\t\techo something else\n\t}\n', stderr: '' };
    seed();
    const unanswered = await txn({ service: 'running', scanPlist: plistFor(jobStore), prepare: scanAnswer(timedOut) });
    const unansweredOk = unanswered.result.status === 'deferred' && /did not say whether the scheduled-scan job io\.career-ops\.scheduled-scan is loaded/.test(unanswered.result.reason) && untouched() && unanswered.events.length === 0;
    seed();
    const storeless = await txn({ service: 'running', prepare: scanAnswer(noStore) });
    const storelessOk = storeless.result.status === 'deferred' && /loaded, but its command does not name the store it runs on/.test(storeless.result.reason) && untouched() && storeless.events.length === 0;
    if (unansweredOk && storelessOk) {
      pass('darwin: a loaded scan job that cannot be told (the query fails, or its command names no store) defers the update before anything is stopped');
    } else fail(`loaded scan job unknown: ${JSON.stringify({ unanswered: unanswered.result, storeless: storeless.result })}`);

    seed();
    const odd = await txn({ service: 'running', scanPlist: '<string>a command this updater cannot read</string>' });
    if (odd.result.status === 'deferred' && /scheduled scan is installed .*cannot be told/.test(odd.result.reason) && untouched() && odd.events.length === 0) {
      pass('an installed scan job whose store cannot be read: deferred before anything is stopped, rather than assumed idle');
    } else fail(`unreadable scan job: ${JSON.stringify(odd)}`);
  }
  if (process.platform !== 'win32') {
    // The repository's commit hooks run on the web/ commit as `git commit`
    // would run them; one that fails, or changes what is committed, stops it.
    const hooksDir = join(repo, '.git', 'hooks');
    const hookLog = join(base, 'hook-log.txt');
    const hook = (name, body) => {
      mkdirSync(hooksDir, { recursive: true });
      writeFileSync(join(hooksDir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(hooksDir, name), 0o755);
    };
    const clearHooks = () => {
      for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']) rmSync(join(hooksDir, name), { force: true });
      rmSync(hookLog, { force: true });
    };
    try {
      seed();
      clearHooks();
      hook('pre-commit', `echo "pre-commit $(git diff --cached --name-only | tr '\\n' ' ')" >> '${hookLog}'`);
      hook('prepare-commit-msg', `echo "prepare-commit-msg $2" >> '${hookLog}'`);
      // A commit-msg hook that adds a line and drops everything else after the subject.
      hook('commit-msg', `head -1 "$1" > "$1.new" && printf '\\nReviewed-by: hook\\n' >> "$1.new" && mv "$1.new" "$1" && echo commit-msg >> '${hookLog}'`);
      hook('post-commit', `echo "post-commit $(git rev-parse HEAD)" >> '${hookLog}'`);
      const { result } = await txn();
      const log = existsSync(hookLog) ? read(hookLog).trim().split('\n') : [];
      const body = git(repo, 'log', '-1', '--format=%B');
      const staged = (log[0] || '').replace(/^pre-commit /, '').trim().split(' ');
      if (updatedTo(result) && log.length === 4 && log[0].startsWith('pre-commit ') && staged.length > 0 && staged.every((f) => f.startsWith('web/'))
        && log[1] === 'prepare-commit-msg message' && log[2] === 'commit-msg' && log[3] === `post-commit ${repoHead()}`
        && /^chore: auto-update system files to v0: web\/ 1\.0\.0 -> 2\.0\.0\n\nReviewed-by: hook\n\nCareer-Ops-Web-Update: run-/.test(body)) {
        pass('commit hooks run in git commit\'s order on the web/ commit: pre-commit sees only web/ staged, the message hooks\' edit is kept, the run trailer restored');
      } else fail(`hooks run: ${JSON.stringify({ result, log, body })}`);

      seed();
      clearHooks();
      hook('pre-commit', 'echo "lint failed" >&2; exit 1');
      const rejected = await txn({ service: 'running' });
      if (rejected.result.status === 'rolled-back' && /pre-commit hook failed/.test(rejected.result.error || JSON.stringify(rejected.result)) && untouched()
        && !rejected.events.includes('npm ci') && rejected.state() === 'running') {
        pass('a pre-commit hook that fails: no commit, the previous web/ back, the service started again');
      } else fail(`failing pre-commit: ${JSON.stringify(rejected)}`);

      seed();
      clearHooks();
      hook('commit-msg', 'exit 1');
      const badMessage = await txn();
      if (badMessage.result.status === 'rolled-back' && untouched()) pass('a commit-msg hook that fails: no commit, the previous web/ back');
      else fail(`failing commit-msg: ${JSON.stringify(badMessage.result)}`);

      seed();
      clearHooks();
      hook('pre-commit', "echo formatted >> web/package.json && git add web/package.json");
      const reformatted = await txn();
      if (reformatted.result.status === 'rolled-back' && /changed the files being committed/.test(JSON.stringify(reformatted.result)) && untouched()) {
        pass('a pre-commit hook that changes what is committed: refused, since web/ must match the target, and rolled back');
      } else fail(`reformatting pre-commit: ${JSON.stringify(reformatted.result)}`);

      seed();
      clearHooks();
      hook('pre-commit', 'exit 0');
      const oldGit = await txn({ service: 'running', hookRun: false });
      if (oldGit.result.status === 'deferred' && /commit hooks \(pre-commit\).*git 2\.36/.test(oldGit.result.reason) && untouched() && oldGit.events.length === 0) {
        pass('commit hooks and a git that cannot run them for the web/ commit: deferred before anything is stopped or moved');
      } else fail(`old git with hooks: ${JSON.stringify(oldGit)}`);
      clearHooks();
      seed();
      if (updatedTo((await txn({ hookRun: false })).result)) pass('the same git with no commit hooks: updated as usual');
      else fail('old git without hooks did not update');
    } finally {
      clearHooks();
    }
  }
  {
    // commit.gpgSign: the web/ commit is signed, as git commit would sign it.
    const keygen = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'web-update-test', '-f', join(base, 'signing-key')], { encoding: 'utf-8' });
    if (keygen.status === 0) {
      seed();
      // The fixture's environment turns signing off for every git it runs; this run sets it on.
      const signing = { ...gitEnv, GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'commit.gpgSign', GIT_CONFIG_VALUE_0: 'true',
        GIT_CONFIG_KEY_1: 'gpg.format', GIT_CONFIG_VALUE_1: 'ssh', GIT_CONFIG_KEY_2: 'user.signingkey', GIT_CONFIG_VALUE_2: join(base, 'signing-key') };
      const { result } = await txn({ env: signing });
      const raw = git(repo, 'cat-file', 'commit', 'HEAD');
      if (updatedTo(result) && /^gpgsig -----BEGIN SSH SIGNATURE-----/m.test(raw)) pass('commit.gpgSign set: the web/ commit carries a signature');
      else fail(`signed commit: ${JSON.stringify(result)} ${raw.slice(0, 200)}`);
    } else pass('commit.gpgSign: skipped, ssh-keygen is not available here');
  }
  {
    // Files written or edited under web/ while the update runs, after its plan
    // was made, are in neither version: the run directory holding them is kept.
    const runDirs = () => (existsSync(webLib.webUpdateDir(ctx)) ? readdirSync(webLib.webUpdateDir(ctx)).filter((n) => n.startsWith('run-')) : []);
    const keptHas = (rel) => runDirs().some((run) => existsSync(join(webLib.webUpdateDir(ctx), run, ...rel.split('/'))));
    seed();
    const during = await txn({
      service: 'running', npmFail: 'run',
      duringNpm: (args) => {
        if (args[0] !== 'ci') return;
        write('web/my-notes.md', 'written during the build\n');
        write('web/package.json', `${read(join(repo, 'web', 'package.json'))}// edited during the build\n`);
      },
    });
    if (during.result.status === 'rolled-back' && untouched() && keptHas('failed/my-notes.md') && keptHas('failed/package.json')
      && during.warnings.some((w) => /Kept .*neither web\/ version.*failed\//.test(w))) {
      pass('a failed build after files were written or edited in the new web/: the old web/ is back and the failed tree with those files is kept, and said so');
    } else fail(`files written during a failed build: ${JSON.stringify({ result: during.result, warnings: during.warnings, runs: runDirs() })}`);

    seed();
    const beforeCarry = await txn({ service: 'running', prepare: afterSecondListing(() => write('web/late.env', 'WRITTEN=after-plan\n')) });
    if (beforeCarry.result.status === 'updated' && !beforeCarry.result.carried.includes('late.env') && keptHas('previous/late.env')
      && beforeCarry.warnings.some((w) => /Kept .*previous\/late\.env/.test(w))) {
      pass('a file written in web/ after its files were listed for the carry, before the swap: the update finishes and the previous tree holding it is kept, not deleted');
    } else fail(`file written before the carry: ${JSON.stringify({ result: beforeCarry.result, warnings: beforeCarry.warnings, runs: runDirs() })}`);

    // The same late write, under install output and declared as the user's
    // own: output is deleted with its tree, a declared path in it is not. The
    // file is written as the old tree is renamed away, after both listings.
    const lateUnderOutput = async (prepare) => {
      seed();
      const realRename = fsCjs.renameSync;
      let lateWrites = 0;
      fsCjs.renameSync = function (from) {
        if (String(from) === join(repo, 'web') && lateWrites++ === 0) write('web/node_modules/mine.json', '{"mine":true}\n');
        return realRename.apply(this, arguments);
      };
      syncBuiltinESMExports();
      try {
        return { ...(await txn({ service: 'running', prepare })), lateWrites };
      } finally {
        fsCjs.renameSync = realRename;
        syncBuiltinESMExports();
      }
    };
    const keptAndNamed = (run) => run.result.status === 'updated' && run.lateWrites > 0 && keptHas('previous/node_modules/mine.json')
      && run.warnings.some((w) => /Kept .*previous\/node_modules\/mine\.json/.test(w)) && read(join(repo, 'web', 'node_modules', '.installed')) === '2.0.0';
    const declaredLate = await lateUnderOutput((c) => { c.userPaths = () => ['web/node_modules/mine.json']; });
    if (keptAndNamed(declaredLate)) {
      pass('a declared file written under web/node_modules after the last listing: the previous tree holding it is kept and named, not deleted with its install output');
    } else fail(`declared file written late under install output: ${JSON.stringify({ result: declaredLate.result, lateWrites: declaredLate.lateWrites, warnings: declaredLate.warnings, runs: runDirs() })}`);
    // The cleanup check matches a declaration as the plan does. On a
    // filesystem that folds case, `Web/node_modules/mine.json` declares the
    // same file, and the plan would have refused it had it been there.
    const foldedLate = await lateUnderOutput((c) => { c.caseInsensitive = true; c.userPaths = () => ['Web/node_modules/mine.json']; });
    if (keptAndNamed(foldedLate)) {
      pass('the same file declared in another case on a case-folding filesystem: kept and named too, by the plan\'s own matching');
    } else fail(`late file declared in another case: ${JSON.stringify({ result: foldedLate.result, lateWrites: foldedLate.lateWrites, warnings: foldedLate.warnings, runs: runDirs() })}`);
    // A declaration that covers the output itself: none was there when web/
    // was listed, so the plan went ahead, and the output written late is the
    // user's by that declaration.
    const coveredLate = await lateUnderOutput((c) => { c.userPaths = () => ['web/node_modules/']; rmSync(join(repo, 'web', 'node_modules'), { recursive: true, force: true }); });
    if (coveredLate.result.status === 'updated' && coveredLate.lateWrites > 0 && keptHas('previous/node_modules/mine.json')
      && coveredLate.warnings.some((w) => /Kept .*previous\/node_modules\//.test(w))) {
      pass('a declared directory that is the install output, written late: the previous tree holding it is kept and named');
    } else fail(`late output under a declared directory: ${JSON.stringify({ result: coveredLate.result, lateWrites: coveredLate.lateWrites, warnings: coveredLate.warnings, runs: runDirs() })}`);
    // Install output that is a symlink: git lists it as a file, and a declared
    // path reached through it is still the user's. Written late, it keeps the
    // tree its target is in, whether the link is relative (it moves with the
    // tree) or absolute into web/ (it then leads to the new web/).
    const linkedOutput = (to) => (c) => {
      c.userPaths = () => ['web/node_modules/mine.json'];
      rmSync(join(repo, 'web', 'node_modules'), { recursive: true, force: true });
      mkdirSync(join(repo, 'web', '.next'), { recursive: true });
      symlinkSync(to, join(repo, 'web', 'node_modules'), 'dir');
    };
    let links = true;
    try {
      symlinkSync('.', join(base, 'link-probe'), 'dir');
      rmSync(join(base, 'link-probe'), { force: true });
    } catch {
      links = false;
    }
    if (!links) pass('declared files under symlinked install output: skipped, no symlinks here');
    else {
      const viaLink = (run) => run.result.status === 'updated' && run.lateWrites > 0 && keptHas('previous/.next/mine.json')
        && run.warnings.some((w) => /Kept .*previous\/node_modules\/mine\.json/.test(w)) && read(join(repo, 'web', 'node_modules', '.installed')) === '2.0.0';
      const relativeLink = await lateUnderOutput(linkedOutput('.next'));
      const relativeOk = viaLink(relativeLink);
      const absoluteLink = await lateUnderOutput(linkedOutput(join(repo, 'web', '.next')));
      if (relativeOk && viaLink(absoluteLink)) {
        pass('a declared file written late through a symlinked web/node_modules: the tree holding it is kept and named, for a relative link and for an absolute one into web/');
      } else fail(`late file through symlinked output: ${JSON.stringify({ relative: { result: relativeLink.result, warnings: relativeLink.warnings }, absolute: { result: absoluteLink.result, warnings: absoluteLink.warnings }, runs: runDirs() })}`);
      // A chain: node_modules -> .next (relative), and .next -> web/dist by an
      // absolute path. The file lands in dist/, and after the swap the second
      // link leads to the new web/: the path is followed inside the kept tree.
      const chained = await lateUnderOutput((c) => {
        c.userPaths = () => ['web/node_modules/mine.json'];
        rmSync(join(repo, 'web', 'node_modules'), { recursive: true, force: true });
        mkdirSync(join(repo, 'web', 'dist'), { recursive: true });
        symlinkSync(join(repo, 'web', 'dist'), join(repo, 'web', '.next'), 'dir');
        symlinkSync('.next', join(repo, 'web', 'node_modules'), 'dir');
      });
      if (chained.result.status === 'updated' && chained.lateWrites > 0 && keptHas('previous/dist/mine.json')
        && chained.warnings.some((w) => /Kept .*previous\/node_modules\/mine\.json/.test(w))) {
        pass('the same through a chain of links (node_modules -> .next -> web/dist by an absolute path): the tree holding the file is kept and named');
      } else fail(`late file through chained output links: ${JSON.stringify({ result: chained.result, lateWrites: chained.lateWrites, warnings: chained.warnings, runs: runDirs() })}`);
      // A backslash in a link's target is a character of the name on POSIX,
      // not a separator: `.next\cache` is one directory.
      if (process.platform === 'win32') pass('a link target with a backslash in a name: skipped, a separator on Windows');
      else {
        const backslashed = await lateUnderOutput((c) => {
          c.userPaths = () => ['web/node_modules/mine.json'];
          rmSync(join(repo, 'web', 'node_modules'), { recursive: true, force: true });
          mkdirSync(join(repo, 'web', '.next\\cache'), { recursive: true });
          symlinkSync('.next\\cache', join(repo, 'web', 'node_modules'), 'dir');
        });
        if (backslashed.result.status === 'updated' && backslashed.lateWrites > 0 && keptHas('previous/.next\\cache/mine.json')
          && backslashed.warnings.some((w) => /Kept .*previous\/node_modules\/mine\.json/.test(w))) {
          pass('a link target with a backslash in a directory name (.next\\cache): followed as one name, and the tree holding the file is kept');
        } else fail(`late file through a link target with a backslash: ${JSON.stringify({ result: backslashed.result, lateWrites: backslashed.lateWrites, warnings: backslashed.warnings, runs: runDirs() })}`);
      }
      // And one that is already there when web/ is listed stops the update at
      // the plan, like a declared file in a real output directory.
      seed();
      const there = await txn({
        service: 'running',
        prepare: (c) => {
          linkedOutput('.next')(c);
          write('web/.next/mine.json', '{"mine":true}\n');
        },
      });
      if (there.result.status === 'deferred' && there.result.plan?.userOwned?.includes('web/node_modules/mine.json')
        && read(join(repo, 'web', '.next', 'mine.json')) === '{"mine":true}\n' && repoHead() === v1Sha && !there.events.some((e) => /bootout|npm/.test(e))) {
        pass('a declared file already there under a symlinked web/node_modules: deferred at the plan, nothing stopped or moved');
      } else fail(`declared file under symlinked output at plan time: ${JSON.stringify({ result: there.result, events: there.events })}`);
    }

    seed();
    const clean = await txn({ service: 'running', npmFail: 'ci' });
    if (clean.result.status === 'rolled-back' && runDirs().length === 0 && !clean.warnings.some((w) => /Kept/.test(w))) {
      pass('nothing written meanwhile: the run directory is removed (its trees hold only the two versions and their build output)');
    } else fail(`clean rollback kept a directory: ${JSON.stringify({ warnings: clean.warnings, runs: runDirs() })}`);
  }
  if (process.platform !== 'win32') {
    // Hooks defined in git config (hook.<name>.event), not as files, run too.
    seed();
    const configHook = { ...gitEnv, GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_1: 'hook.gate.event', GIT_CONFIG_VALUE_1: 'pre-commit',
      GIT_CONFIG_KEY_2: 'hook.gate.command', GIT_CONFIG_VALUE_2: 'echo "blocked by a config hook" >&2; exit 1' };
    const listSupported = webLib.createWebUpdateContext({ root: repo, dataRoot: repo, env: gitEnv, locallyModified: () => [], log: () => {}, warn: () => {} }).gitHookListSupported();
    if (listSupported) {
      const gated = await txn({ env: configHook });
      if (gated.result.status === 'rolled-back' && /pre-commit hook failed/.test(JSON.stringify(gated.result)) && untouched()) {
        pass('a pre-commit hook defined in git config fails: the web/ commit is not made, and the update is undone');
      } else fail(`config-defined hook: ${JSON.stringify(gated.result)}`);
    } else pass('config-defined hooks: skipped, this git has no `git hook list` (and so no config hooks)');

    // A pre-commit hook that rewrites web/ on disk without staging it.
    const hooksDir = join(repo, '.git', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(join(hooksDir, 'pre-commit'), '#!/bin/sh\necho "/* formatted */" >> web/package.json\n');
    chmodSync(join(hooksDir, 'pre-commit'), 0o755);
    try {
      seed();
      const unstaged = await txn();
      if (unstaged.result.status === 'rolled-back' && /rewrote web\/package\.json/.test(JSON.stringify(unstaged.result)) && untouched()) {
        pass('a pre-commit hook that rewrites web/ on disk without staging: refused and rolled back, so the commit and disk never differ');
      } else fail(`unstaged hook rewrite: ${JSON.stringify(unstaged.result)}`);
    } finally {
      rmSync(join(hooksDir, 'pre-commit'), { force: true });
    }
  }
  {
    // Killed after the web/ commit was made but before it was recorded, and the
    // user committed on top before recover-web: the commit is named, not undone.
    seed();
    const crash = crashAtIndexRename();
    const journal = webLib.readWebJournal(ctx);
    const webCommit = repoHead();
    if (crash.status !== 0 && journal && !journal.newCommit && webCommit !== v1Sha) {
      write('user.txt', 'mine\n');
      git(repo, 'add', 'user.txt');
      git(repo, 'commit', '-q', '-m', 'user work');
      const result = webLib.recoverWebUpdate(ctx);
      if (result.status === 'restored' && result.headNote && result.headNote.includes(webCommit) && git(repo, 'log', '-1', '--format=%s') === 'user work') {
        pass('killed before the web/ commit was recorded, then committed on: recovery names the web/ commit to revert and leaves HEAD alone');
      } else fail(`unrecorded commit after a user commit: ${JSON.stringify(result)}`);
    } else fail(`crash after reset: status=${crash.status} journal=${JSON.stringify(journal)} ${crash.stderr.slice(-300)}`);
  }
  // The index's web/ entries against a commit's web/: '' when they match.
  const indexWebVs = (commit) => git(repo, 'diff', '--cached', '--name-only', commit, '--', 'web/');
  // Killed right after the web/ commit's own index reset, before the commit was
  // recorded; the marker says the kill landed there and not at a neighbour.
  const crashAfterReset = () => {
    seed();
    rmSync(reachedFile, { force: true });
    const crash = spawnSync(process.execPath, ['-e', crashScript({ afterRenameTo: 'index' })], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
    let landed = null;
    try { landed = JSON.parse(read(reachedFile)); } catch { /* not reached */ }
    const webCommit = repoHead();
    const journal = webLib.readWebJournal(ctx);
    const ok = crash.status !== 0 && landed?.renamedTo === 'index' && /index\.lock$/.test(landed.from) && journal !== null && !journal.newCommit && webCommit !== v1Sha
      && indexWebVs(webCommit) === '';
    return { ok, webCommit, detail: `status=${crash.status} landed=${JSON.stringify(landed)} journal=${JSON.stringify(journal)} ${crash.stderr.slice(-300)}` };
  };
  for (const [label, failing, committedOn] of [
    ['its parent cannot be read', 'rev-list', false],
    ['whether the pre-update commit is under HEAD cannot be told', 'merge-base', true],
  ]) {
    // Killed before the web/ commit was recorded, then a git error while looking
    // for it: whether it is on HEAD is unknown, so the journal stays for a retry.
    const { ok, webCommit, detail } = crashAfterReset();
    if (!ok) {
      fail(`crash after reset (${label}): ${detail}`);
      continue;
    }
    if (committedOn) {
      write('user.txt', 'mine\n');
      git(repo, 'add', 'user.txt');
      git(repo, 'commit', '-q', '-m', 'user work');
    }
    const headThen = repoHead();
    const broken = {
      ...ctx,
      git: (...args) => {
        if (args[0] === failing) throw Object.assign(new Error(`git ${failing} failed: fatal: unable to read object`), { status: 128 });
        return ctx.git(...args);
      },
    };
    let error = '';
    try {
      webLib.recoverWebUpdate(broken);
    } catch (err) {
      error = err.message;
    }
    const kept = webLib.readWebJournal(ctx) !== null && repoHead() === headThen && indexWebVs(headThen) === '' && /could not be told/.test(error);
    const retried = kept ? webLib.recoverWebUpdate(ctx) : null;
    // HEAD left on the user's commit keeps its index; HEAD moved back brings the index's web/ with it.
    const settled = committedOn
      ? retried?.status === 'restored' && retried.headNote?.includes(webCommit) && repoHead() === headThen && indexWebVs(headThen) === ''
      : retried?.status === 'restored' && untouched() && indexWebVs(v1Sha) === '';
    if (kept && settled) {
      pass(`killed before the web/ commit was recorded, and ${label}: recovery keeps the journal and leaves HEAD and the index alone; the next recover-web settles it`);
    } else fail(`indeterminate web/ commit (${label}): ${JSON.stringify({ error, kept, retried, head: repoHead(), index: indexWebVs(v1Sha) })}`);
  }
  for (const [label, stageOwn] of [['', false], [', with a file of the user\'s staged under web/', true]]) {
    // Killed before the web/ commit was recorded, then HEAD moved back to the
    // commit before by hand: the commit is out of reach, but the index still
    // holds the update's web/, so recovery resets it. Entries that are neither
    // version are the user's and stay staged.
    const { ok, detail } = crashAfterReset();
    if (!ok) {
      fail(`crash after reset, HEAD moved back by hand${label}: ${detail}`);
      continue;
    }
    git(repo, 'update-ref', 'HEAD', v1Sha);
    if (stageOwn) {
      write('web/mine.ts', 'mine\n');
      git(repo, 'add', 'web/mine.ts');
    }
    const staged = indexWebVs(v1Sha);
    // Mode, blob and stage of every web/ entry: a staged blob replaced in place shows.
    const entriesBefore = git(repo, 'ls-files', '-s', '--', 'web/');
    let result;
    try {
      result = webLib.recoverWebUpdate(ctx);
    } catch (err) {
      result = { status: 'threw', error: err.message };
    }
    const index = indexWebVs(v1Sha);
    const indexRight = stageOwn ? git(repo, 'ls-files', '-s', '--', 'web/') === entriesBefore && index.includes('web/mine.ts') : index === '';
    if (staged !== '' && result.status === 'restored' && repoHead() === v1Sha && indexRight && webLib.readWebJournal(ctx) === null) {
      pass(`killed before the web/ commit was recorded, HEAD moved back by hand${label}: ${stageOwn ? 'the staged web/ entries are left as they are' : 'the update\'s web/ entries are taken out of the index'}`);
    } else fail(`HEAD moved back by hand${label}: ${JSON.stringify({ result, staged, index })}`);
    if (stageOwn) git(repo, 'rm', '-q', '--cached', 'web/mine.ts');
  }
  {
    // The target's web/ already staged by the user (worktree and index), and
    // the update killed during staging: it never wrote the index, so recovery
    // leaves the user's staged entries as they were.
    seed();
    git(repo, 'restore', '--source', target, '--staged', '--worktree', '--', 'web');
    const entriesBefore = git(repo, 'ls-files', '-s', '--', 'web/');
    rmSync(reachedFile, { force: true });
    const crash = spawnSync(process.execPath, ['-e', crashScript({ rename: journalRenamesBefore('carrying') })], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
    let landed = null;
    try { landed = JSON.parse(read(reachedFile)); } catch { /* not reached */ }
    const journal = webLib.readWebJournal(ctx);
    let result;
    try {
      result = webLib.recoverWebUpdate(ctx);
    } catch (err) {
      result = { status: 'threw', error: err.message };
    }
    if (crash.status !== 0 && landed !== null && journal?.phase === 'staging' && !journal.indexWrite && result.status === 'restored'
      && repoHead() === v1Sha && git(repo, 'ls-files', '-s', '--', 'web/') === entriesBefore && indexWebVs(target) === '') {
      pass('the target\'s web/ staged by the user, update killed while staging: recovery leaves those staged entries as they were');
    } else fail(`pre-staged target, killed while staging: ${JSON.stringify({ status: crash.status, landed, phase: journal?.phase, result, index: indexWebVs(target) })}`);
    git(repo, 'reset', '-q', '--', 'web');
  }
  {
    // A file staged under web/ while the update runs (here, after web/ was
    // looked at for the last time, just before the carry): the commit is not
    // made over it, the update is undone, and the staged entry is still there.
    seed();
    let entriesAt = '';
    const during = await txn({
      service: 'running',
      prepare: afterSecondListing(() => {
        write('web/staged-meanwhile.ts', 'mine\n');
        git(repo, 'add', 'web/staged-meanwhile.ts');
        entriesAt = git(repo, 'ls-files', '-s', '--', 'web/');
      }),
    });
    if (during.result.status === 'rolled-back' && /staged while the update ran/.test(during.result.reason) && repoHead() === v1Sha
      && git(repo, 'ls-files', '-s', '--', 'web/') === entriesAt && entriesAt.includes('web/staged-meanwhile.ts') && webLib.readWebJournal(ctx) === null) {
      pass('a file staged under web/ while the update runs: no commit, the update undone, and the staged entry kept as it was');
    } else fail(`staged during the update: ${JSON.stringify({ result: during.result, head: repoHead() === v1Sha, entries: git(repo, 'ls-files', '-s', '--', 'web/') === entriesAt })}`);
    git(repo, 'rm', '-q', '--cached', '--ignore-unmatch', 'web/staged-meanwhile.ts');
  }
  if (hardLinks) {
    // The same refusal, and index.lock cannot be removed as the handoff gives
    // up (a scanner holds it, say): the run's second name for the lock stays
    // with it, so the undo that follows can still prove the lock is the
    // update's and remove it. (Needs hard links: without them there is no
    // second name.)
    const lockFile = join(repo, '.git', 'index.lock');
    const secondNames = () => readdirSync(join(repo, '.git')).filter((name) => name.startsWith('career-ops-index-lock-'));
    const realRm = fsCjs.rmSync;
    let refusals = 0;
    let namesAtRetry = -1;
    fsCjs.rmSync = function (path) {
      if (/[\\/]index\.lock$/.test(String(path)) && existsSync(String(path))) {
        if (refusals++ === 0) throw Object.assign(new Error('EPERM: operation not permitted, unlink'), { code: 'EPERM' });
        if (namesAtRetry < 0) namesAtRetry = secondNames().length;
      }
      return realRm.apply(this, arguments);
    };
    syncBuiltinESMExports();
    let during;
    try {
      seed();
      // Staged after web/ was looked at for the last time: staged any earlier,
      // the second listing refuses it before the handoff takes index.lock, and
      // nothing below would be reached.
      during = await txn({
        service: 'running',
        prepare: afterSecondListing(() => {
          write('web/staged-meanwhile.ts', 'mine\n');
          git(repo, 'add', 'web/staged-meanwhile.ts');
        }),
      });
    } finally {
      fsCjs.rmSync = realRm;
      syncBuiltinESMExports();
    }
    // Hard links work here (the probe above), so the handoff must have got as
    // far as removing index.lock: a run that never did checked nothing.
    if (during.result.status === 'rolled-back' && refusals >= 2 && namesAtRetry === 1 && !existsSync(lockFile) && secondNames().length === 0
      && repoHead() === v1Sha && git(repo, 'ls-files', '--', 'web/staged-meanwhile.ts') !== '' && webLib.readWebJournal(ctx) === null) {
      pass('an index.lock that could not be removed as the handoff gave up: its second name is kept, and the undo removes both');
    } else fail(`index.lock cleanup failure: ${JSON.stringify({ result: during.result, refusals, namesAtRetry, lock: existsSync(lockFile), names: secondNames() })}`);
    rmSync(lockFile, { force: true });
    git(repo, 'rm', '-q', '--cached', '--ignore-unmatch', 'web/staged-meanwhile.ts');
  }
  {
    // A git add made between the handoff check and the index write (here, as
    // HEAD moves to the web/ commit, inside that stretch): git finds the index
    // locked and refuses, so nothing the user staged can be reset away.
    seed();
    write('web/late.ts', 'mine\n');
    let add = null;
    const late = await txn({
      service: 'running',
      prepare: (c) => {
        const real = c.git;
        c.git = (...args) => {
          const out = real(...args);
          if (args[0] === 'update-ref' && args.includes('HEAD') && add === null) {
            add = spawnSync('git', ['add', 'web/late.ts'], { cwd: repo, env: gitEnv, encoding: 'utf-8' });
          }
          return out;
        };
      },
    });
    if (late.result.status === 'updated' && add && add.status !== 0 && /index\.lock/.test(add.stderr)
      && indexWebVs(repoHead()) === '' && !git(repo, 'ls-files', '--', 'web/late.ts')
      && !existsSync(join(repo, '.git', 'index.lock')) && read(join(repo, 'web', 'late.ts')) === 'mine\n') {
      pass('a git add between the handoff check and the index write is refused (index.lock held), and the index is the web/ commit\'s');
    } else fail(`git add in the handoff: ${JSON.stringify({ result: late.result, add: add && { status: add.status, stderr: add.stderr.slice(0, 200) } })}`);
    rmSync(join(repo, 'web', 'late.ts'), { force: true });
  }
  {
    // A web/ blob staged after the plan checked web/ but before the update
    // went on (the runner-lock wait, say), with only the worktree copy put
    // back: the baseline is taken before the plan, so this is caught too.
    seed();
    const own = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, env: gitEnv, encoding: 'utf-8', input: 'staged by the user\n' }).stdout.trim();
    let entriesAt = '';
    const waited = await txn({
      service: 'running',
      prepare: (c) => {
        const real = c.gitRaw;
        c.gitRaw = (...args) => {
          const out = real(...args);
          if (args[0] === 'status' && !entriesAt) {
            git(repo, 'update-index', '--cacheinfo', `100644,${own},web/package.json`);
            entriesAt = git(repo, 'ls-files', '-s', '--', 'web/');
          }
          return out;
        };
      },
    });
    if (waited.result.status !== 'updated' && repoHead() === v1Sha && entriesAt.includes(own)
      && git(repo, 'ls-files', '-s', '--', 'web/') === entriesAt && webLib.readWebJournal(ctx) === null) {
      pass('a web/ blob staged after the plan, before the update went on: no commit, and the staged entry kept as it was');
    } else fail(`staged after the plan: ${JSON.stringify({ result: waited.result, head: repoHead() === v1Sha, kept: git(repo, 'ls-files', '-s', '--', 'web/') === entriesAt })}`);
    git(repo, 'reset', '-q', '--', 'web');
  }
  {
    // The target's web/ staged by the user before the update, which then fails
    // after its commit (the build): the committed undo leaves that staging too.
    seed();
    git(repo, 'restore', '--source', target, '--staged', '--worktree', '--', 'web');
    const entriesBefore = git(repo, 'ls-files', '-s', '--', 'web/');
    const failed = await txn({ service: 'running', npmFail: 'run' });
    if (failed.result.status === 'rolled-back' && repoHead() === v1Sha
      && git(repo, 'ls-files', '-s', '--', 'web/') === entriesBefore && indexWebVs(target) === '') {
      pass('the target\'s web/ staged by the user, build failed after the commit: the undo leaves those staged entries as they were');
    } else fail(`pre-staged target, build failed: ${JSON.stringify({ result: failed.result, events: failed.events, head: repoHead() === v1Sha, index: indexWebVs(target) })}`);
    if (repoHead() !== v1Sha) git(repo, 'reset', '-q', '--hard', v1Sha);
    git(repo, 'reset', '-q', '--', 'web');
  }
  {
    // The new index goes into index.lock in pieces when the system writes
    // fewer bytes than asked: every piece is written before the rename. A write
    // that cannot go on throws before it, so the index stays as it was and the
    // update (HEAD included) is undone.
    const [realWrite, realOpen, realClose] = [fsCjs.writeSync, fsCjs.openSync, fsCjs.closeSync];
    const indexBytes = () => readFileSync(join(repo, '.git', 'index'));
    // Only writes to index.lock are cut short: everything else (the journal)
    // is written as usual.
    const shortWrites = async (answer) => {
      const lockFds = new Set();
      fsCjs.openSync = function (path) {
        const fd = realOpen.apply(this, arguments);
        if (/career-ops-index-lock-|[\\/]index\.lock$/.test(String(path))) lockFds.add(fd);
        return fd;
      };
      fsCjs.closeSync = function (fd) {
        lockFds.delete(fd);
        return realClose.apply(this, arguments);
      };
      fsCjs.writeSync = function (fd, buffer, offset, length, ...rest) {
        if (lockFds.has(fd) && length > 64) {
          if (answer === 'short') return realWrite.call(this, fd, buffer, offset, 64, ...rest);
          return 0;
        }
        return realWrite.apply(this, arguments);
      };
      syncBuiltinESMExports();
      try {
        return await txn({ service: 'running' });
      } finally {
        [fsCjs.writeSync, fsCjs.openSync, fsCjs.closeSync] = [realWrite, realOpen, realClose];
        syncBuiltinESMExports();
      }
    };
    seed();
    const pieces = await shortWrites('short');
    const verified = spawnSync('git', ['ls-files', '-s'], { cwd: repo, env: gitEnv, encoding: 'utf-8' });
    if (pieces.result.status === 'updated' && verified.status === 0 && indexWebVs(repoHead()) === '') {
      pass('an index written in short pieces: all of it lands before the rename, and git reads it');
    } else fail(`short writes: ${JSON.stringify({ result: pieces.result, ls: verified.status, stderr: verified.stderr })}`);

    seed();
    const before = indexBytes();
    const stuck = await shortWrites('none');
    if (stuck.result.status === 'rolled-back' && /could not be written in full/.test(stuck.result.reason) && repoHead() === v1Sha
      && Buffer.compare(indexBytes(), before) === 0 && !existsSync(join(repo, '.git', 'index.lock')) && webLib.readWebJournal(ctx) === null) {
      pass('an index write that cannot finish: no rename, the index byte for byte as it was, and the update undone');
    } else fail(`unfinished index write: ${JSON.stringify({ result: stuck.result, head: repoHead() === v1Sha, same: Buffer.compare(indexBytes(), before) === 0 })}`);
  }
  if (process.platform !== 'win32') {
    // A symlinked index: git writes through the link, so replacing the link
    // would cut the index loose. Deferred before anything is stopped or moved.
    seed();
    const indexFile = join(repo, '.git', 'index');
    const real = join(repo, '.git', 'index-real');
    renameSync(indexFile, real);
    symlinkSync(real, indexFile);
    let linked;
    try {
      linked = await txn({ service: 'running' });
    } finally {
      rmSync(indexFile, { force: true });
      renameSync(real, indexFile);
    }
    if (linked.result.status === 'deferred' && /symbolic link/.test(linked.result.reason) && repoHead() === v1Sha && linked.events.length === 0) {
      pass('a symlinked index: deferred before the dashboard is stopped or anything moves');
    } else fail(`symlinked index: ${JSON.stringify({ result: linked.result, events: linked.events })}`);
  }
  {
    // The dashboard service's state cannot be read: deferred, not assumed stopped.
    seed();
    const c = webLib.createWebUpdateContext({
      root: repo, dataRoot: repo, env: gitEnv, locallyModified: () => [],
      installTimeoutMs: 60_000, buildTimeoutMs: 60_000, lockWaitMs: 100, log: () => {}, warn: () => {},
    });
    const calls = [];
    Object.assign(c, {
      platform: 'win32', sleep: () => {},
      run: (command, args) => {
        calls.push([command, ...args].join(' '));
        if (command === 'powershell.exe' && args.at(-1).includes('recurring scan')) return { status: 0, stdout: 'none\r\n', stderr: '' };
        return { status: 1, stdout: '', stderr: 'Get-ScheduledTask : Access is denied.' };
      },
      runNpm: () => { calls.push('npm'); return { status: 0 }; },
    });
    const result = await webLib.updateWebComponent(c, { source: target, label: 'test', message: () => 'm' });
    if (result.status === 'deferred' && /dashboard service is running cannot be told/.test(result.reason) && untouched() && !calls.some((call) => /schtasks|npm/.test(call))) {
      pass('win32: the dashboard task\'s state cannot be read: deferred before anything is stopped or moved');
    } else fail(`unreadable service state: ${JSON.stringify({ result, calls })}`);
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
      // Cut short or written by hand: each missing field decides what is moved or deleted.
      ['no hadWeb', { phase: 'swapped', hadWeb: undefined }],
      ['no source', { phase: 'swapped', source: undefined }],
      ['no carried list', { phase: 'swapped', carried: undefined }],
      ['no service state', { phase: 'swapped', service: undefined }],
    ];
    for (const [label, fields] of tampered) {
      seed();
      putJournal(fields);
      let message = '';
      try { webLib.recoverWebUpdate(ctx); } catch (err) { message = err.message; }
      if (/cannot be read \(its? /.test(message) && existsSync(journalPath()) && existsSync(webLib.webUpdateDir(ctx)) && repoDiskIs(v1Web) && repoHead() === v1Sha) {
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
    const journal = { version: 1, run: runName, phase: 'swapped', source: target, headBefore: v1Sha, hadWeb: true, carried: ['a:b.txt', 'x\\y'], ignoredCollisions: [], service: { running: false } };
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

  // ── 5. recovery while web/ may be in use, and run folders no journal names ──
  console.log('\n🧪 recover-web: services, scans and processes using web/; leftover run folders');
  // A real interrupted update: killed right after HEAD moved to the web/ commit.
  const interrupted = () => {
    seed();
    const crash = spawnSync(process.execPath, ['-e', crashScript({ afterGit: 'update-ref' })], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
    settleInPlaceLock();
    const journal = webLib.readWebJournal(ctx);
    if (crash.status === 0 || !journal) throw new Error(`the update was not interrupted: ${crash.stderr.slice(-300)}`);
    const runDir = join(webLib.webUpdateDir(ctx), journal.run);
    const snapshot = () => JSON.stringify([repoHead(), read(journalPath()), existsSync(runDir) && readdirSync(runDir).sort(), read(join(repo, 'web', 'package.json'))]);
    // The same, except that the journal may now record the start owed for a
    // dashboard the recovery stopped.
    const files = () => { const [head, , dir, pkg] = JSON.parse(snapshot()); return JSON.stringify([head, dir, pkg]); };
    return { journal, runDir, before: snapshot(), snapshot, filesBefore: files(), files };
  };
  const recoverWith = ({ platform = 'darwin', service = null, run = null, processDirs = null, gitRaw = null, git = null, home = null, env = gitEnv, scanJob = null } = {}) => {
    const warnings = [];
    const events = [];
    let state = service;
    const c = webLib.createWebUpdateContext({
      root: repo, dataRoot: repo, env, locallyModified: () => [], lockWaitMs: 100, log: () => {}, warn: (line) => warnings.push(line),
    });
    Object.assign(c, { platform, uid: 501, home: home || (service ? withPlist : withoutPlist), sleep: () => {} });
    const answer = run || ((command, args) => {
      events.push(`${command} ${args[0]}`);
      if (args[0] === 'print') return state === 'running' ? { status: 0, stdout: loadedHere, stderr: '' } : { status: 113, stdout: '', stderr: 'not found' };
      if (args[0] === 'bootout') { state = 'stopped'; return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'bootstrap') { state = 'running'; return { status: 0, stdout: '', stderr: '' }; }
      return { status: 0, stdout: '', stderr: '' };
    });
    // launchd has no scheduled-scan job loaded unless a test's own `scanJob` answers for it.
    c.run = (command, args, opts) => {
      if (scanJobQuery(command, args)) return scanJob || { status: 113, stdout: '', stderr: 'Could not find service' };
      return command === c.execPath ? resolverAnswer(opts) : answer(command, args, opts);
    };
    if (processDirs) c.processDirs = processDirs;
    if (gitRaw) c.gitRaw = gitRaw(c.gitRaw);
    if (git) c.git = git(c.git);
    let result;
    let error = '';
    try {
      result = webLib.recoverWebUpdate(c);
    } catch (err) {
      error = err.message;
    }
    return { result, error, events, warnings, state: () => state };
  };
  const restoredWell = (r) => r.result?.status === 'restored' && repoHead() === v1Sha && repoDiskIs(v1Web)
    && read(join(repo, 'web', '.env.local')) === 'SECRET=1\n' && webLib.readWebJournal(ctx) === null;
  {
    // The service came back on its own (KeepAlive, a reboot) on the half-updated
    // web/: recovery stops it before moving anything and starts it afterwards.
    const { before, snapshot } = interrupted();
    const r = recoverWith({ service: 'running' });
    const stopAt = r.events.indexOf('launchctl bootout');
    if (before !== '' && restoredWell(r) && stopAt >= 0 && r.events.lastIndexOf('launchctl bootstrap') > stopAt && r.state() === 'running') {
      pass('recover-web with the dashboard service running: stopped before the restore, started again after it');
    } else fail(`recover with a running service: ${JSON.stringify({ ...r, now: snapshot() })}`);
  }
  if (!hardLinks) console.log('  (no hard links in the fixture folder: the cases that prove the index lock by its second name are skipped)');
  if (hardLinks) {
    // Killed as HEAD moved, inside the index handoff: the run died holding
    // index.lock. recover-web removes that lock (the very file it took) and
    // leaves one another git command has taken since.
    interrupted();
    const heldByRun = existsSync(indexLock);
    const r = recoverWith();
    const released = !existsSync(indexLock);
    const { before, snapshot } = interrupted();
    rmSync(indexLock, { force: true });
    writeFileSync(indexLock, '');
    // Another lock at that path, with the run's record still in the journal:
    // not the run's (not the same file as its second name), so it is left and
    // recovery stops on it before anything else; with the lock gone, it finishes.
    const other = recoverWith();
    const otherKept = existsSync(indexLock);
    // Only the run's own second name is gone; HEAD, web/ and the journal's phase are as they were.
    const waited = unresolved(other) && JSON.parse(before)[0] === JSON.parse(snapshot())[0] && JSON.parse(before)[3] === JSON.parse(snapshot())[3] && webLib.readWebJournal(ctx) !== null;
    rmSync(indexLock, { force: true });
    const after = recoverWith();
    if (heldByRun && restoredWell(r) && released && otherKept && waited && restoredWell(after) && ownNames().length === 0) {
      pass('an index.lock the interrupted run held is removed by recover-web; another one at that path is left, and recovery stops on it until it is gone');
    } else fail(`index.lock after a crash: ${JSON.stringify({ heldByRun, released, r: r.result?.status ?? r.error, other: other.result?.status ?? other.error, otherKept, waited, after: after.result?.status ?? after.error, own: ownNames() })}`);
  }
  if (hardLinks) {
    for (const link of ['before', 'after']) {
      // Killed at the index handoff's lock, before git could see it or right
      // after: the journal records the lock under the run's own name first, so
      // recover-web removes both names and git can write the index again.
      seed();
      const crash = spawnSync(process.execPath, ['-e', crashScript({ link })], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
      let landed = null;
      try { landed = JSON.parse(read(join(base, 'crash-reached.json'))); } catch { /* not reached */ }
      rmSync(join(base, 'crash-reached.json'), { force: true });
      const journal = webLib.readWebJournal(ctx);
      const heldAtCrash = existsSync(indexLock);
      const ownAtCrash = ownNames().length;
      const r = recoverWith();
      const add = spawnSync('git', ['add', '--', 'web/package.json'], { cwd: repo, env: gitEnv, encoding: 'utf-8' });
      if (crash.status !== 0 && landed?.link === link && journal?.indexLock?.own && heldAtCrash === (link === 'after') && ownAtCrash === 1
        && restoredWell(r) && !existsSync(indexLock) && ownNames().length === 0 && add.status === 0) {
        pass(`killed ${link} the index lock was linked: recorded first, so recover-web removes it and git writes the index again`);
      } else fail(`killed ${link} the lock link: ${JSON.stringify({ status: crash.status, landed, lock: journal?.indexLock, heldAtCrash, ownAtCrash, r: r.result?.status ?? r.error, left: ownNames(), add: add.stderr })}`);
    }
  }
  {
    // No hard links (the link is refused): the lock is taken in place, with no
    // second name to prove it by. The update itself works as before.
    const realLink = fsCjs.linkSync;
    fsCjs.linkSync = function (from, to) {
      if (/[\\/]index\.lock$/.test(String(to))) throw Object.assign(new Error('ENOTSUP: operation not supported, link'), { code: 'ENOTSUP' });
      return realLink.apply(this, arguments);
    };
    syncBuiltinESMExports();
    let direct;
    try {
      seed();
      direct = await txn();
    } finally {
      fsCjs.linkSync = realLink;
      syncBuiltinESMExports();
    }
    if (updatedTo(direct.result) && indexWebVs(repoHead()) === '' && !existsSync(indexLock) && ownNames().length === 0 && webLib.readWebJournal(ctx) === null) {
      pass('without hard links the index lock is taken in place: the update completes, and neither the lock nor a second name is left');
    } else fail(`update without hard links: ${JSON.stringify({ result: direct.result, lock: existsSync(indexLock), own: ownNames() })}`);

    // Such a lock removed by hand and taken by a git command while the update
    // still holds its descriptor: the cleanup compares index.lock with that
    // open descriptor (which no other file's inode can match), finds another
    // file, and leaves it.
    fsCjs.linkSync = function (from, to) {
      if (/[\\/]index\.lock$/.test(String(to))) throw Object.assign(new Error('ENOTSUP: operation not supported, link'), { code: 'ENOTSUP' });
      return realLink.apply(this, arguments);
    };
    syncBuiltinESMExports();
    let replaced;
    let released;
    let swapped = false;
    let heldInPlace = false;
    // The handoff gives up while it holds the lock (its index reading fails),
    // with the lock replaced first or left as it is.
    const failingUnderLock = (swap) => (c) => {
      const real = c.gitRaw;
      let failed = false;
      c.gitRaw = (...args) => {
        if (args[0] === 'ls-files' && existsSync(indexLock) && !failed) {
          failed = true;
          if (swap) {
            swapped = true;
            fsCjs.unlinkSync(indexLock);
            writeFileSync(indexLock, 'another writer');
          } else heldInPlace = true;
          throw new Error('git ls-files failed');
        }
        return real(...args);
      };
    };
    try {
      seed();
      released = await txn({ prepare: failingUnderLock(false) });
      released.lockLeft = existsSync(indexLock);
      seed();
      replaced = await txn({ prepare: failingUnderLock(true) });
    } finally {
      fsCjs.linkSync = realLink;
      syncBuiltinESMExports();
    }
    const othersLock = existsSync(indexLock) ? read(indexLock) : '';
    rmSync(indexLock, { force: true });
    if (heldInPlace && released.result.status === 'rolled-back' && !released.lockLeft
      && swapped && replaced.result.status === 'rolled-back' && /could not be read, so the web\/ commit was not made/.test(replaced.result.reason)
      && othersLock === 'another writer' && repoHead() === v1Sha && webLib.readWebJournal(ctx) === null) {
      pass('an index.lock taken in place: the cleanup compares it with the open descriptor, removes it while it is that file, and leaves another writer\'s lock that replaced it');
    } else fail(`in-place lock cleanup: ${JSON.stringify({ heldInPlace, released: released.result, lockLeft: released.lockLeft, swapped, replaced: replaced.result, othersLock })}`);

    {
      // The same undo with nothing to write to the index (the staged entries
      // are the user's), its lock taken in place, and that lock impossible to
      // compare with the descriptor as it is released: the lock is left, and so
      // are its record and the journal, instead of a recovery reported as done
      // with index.lock still in the way.
      const { ok, detail } = crashAfterReset();
      if (!ok) fail(`crash after reset, in-place lock that cannot be checked: ${detail}`);
      else {
        git(repo, 'update-ref', 'HEAD', v1Sha);
        write('web/mine.ts', 'mine\n');
        git(repo, 'add', 'web/mine.ts');
        const lockFile = join(repo, '.git', 'index.lock');
        const [realLink, realFstat] = [fsCjs.linkSync, fsCjs.fstatSync];
        let underLock = false;
        let refused = 0;
        fsCjs.linkSync = function (from, to) {
          if (/[\\/]index\.lock$/.test(String(to))) throw Object.assign(new Error('ENOTSUP: operation not supported, link'), { code: 'ENOTSUP' });
          return realLink.apply(this, arguments);
        };
        fsCjs.fstatSync = function () {
          if (underLock && refused === 0) {
            refused++;
            throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' });
          }
          return realFstat.apply(this, arguments);
        };
        syncBuiltinESMExports();
        let r;
        try {
          r = recoverWith({ gitRaw: (real) => (...args) => {
            if (args[0] === 'diff' && existsSync(lockFile)) underLock = true;
            return real(...args);
          } });
        } finally {
          [fsCjs.linkSync, fsCjs.fstatSync] = [realLink, realFstat];
          syncBuiltinESMExports();
        }
        const kept = webLib.readWebJournal(ctx);
        const lockLeft = existsSync(lockFile);
        rmSync(lockFile, { force: true });
        const after = recoverWith();
        const mineStaged = indexWebVs(v1Sha).includes('web/mine.ts');
        if (refused === 1 && /index\.lock was taken for the update and could not be checked before it was released \(EIO/.test(r.error ?? '') && lockLeft
          && kept?.indexLock?.path === lockFile && after.result?.status === 'restored' && mineStaged && webLib.readWebJournal(ctx) === null) {
          pass('an undo that writes no index, its in-place lock impossible to check on release: the lock, its record and the journal are kept; recover-web finishes once the lock is removed');
        } else fail(`in-place lock unchecked on a no-write undo: ${JSON.stringify({ refused, error: r.error, status: r.result?.status, lockLeft, kept: kept?.indexLock ?? null, after: after.result?.status ?? after.error, mineStaged })}`);
        git(repo, 'rm', '-q', '--cached', 'web/mine.ts');
      }
    }
    // The in-place lock is created, then its record cannot be written and the
    // lock cannot be removed either: the update is not reported as undone
    // with git unable to write the index. The journal and the lock stay, and
    // recover-web finishes once the lock is removed by hand.
    {
      const [realRename, realRm] = [fsCjs.renameSync, fsCjs.rmSync];
      let journalRefused = 0;
      let lockRefused = 0;
      fsCjs.linkSync = function (from, to) {
        if (/[\\/]index\.lock$/.test(String(to))) throw Object.assign(new Error('ENOTSUP: operation not supported, link'), { code: 'ENOTSUP' });
        return realLink.apply(this, arguments);
      };
      fsCjs.renameSync = function (from, to) {
        if (/[\\/]journal\.json$/.test(String(to)) && existsSync(indexLock) && journalRefused === 0) {
          journalRefused++;
          throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
        }
        return realRename.apply(this, arguments);
      };
      fsCjs.rmSync = function (path) {
        if (/[\\/]index\.lock$/.test(String(path)) && existsSync(String(path)) && journalRefused > 0 && lockRefused === 0) {
          lockRefused++;
          throw Object.assign(new Error('EPERM: operation not permitted, unlink'), { code: 'EPERM' });
        }
        return realRm.apply(this, arguments);
      };
      syncBuiltinESMExports();
      let stuck;
      try {
        seed();
        stuck = await txn();
      } finally {
        [fsCjs.linkSync, fsCjs.renameSync, fsCjs.rmSync] = [realLink, realRename, realRm];
        syncBuiltinESMExports();
      }
      const kept = webLib.readWebJournal(ctx);
      const lockLeft = existsSync(indexLock);
      rmSync(indexLock, { force: true });
      const then = recoverWith();
      if (journalRefused === 1 && lockRefused === 1 && stuck.result.status === 'unrecovered' && /could be neither recorded .* nor removed/.test(stuck.result.reason)
        && lockLeft && kept?.indexLock?.path === indexLock && restoredWell(then)) {
        pass('an in-place index.lock that could be neither recorded nor removed: not reported as undone; the journal and the lock stay until the lock is removed by hand');
      } else fail(`in-place lock neither recorded nor removed: ${JSON.stringify({ journalRefused, lockRefused, result: stuck.result, lockLeft, kept: kept?.indexLock, then: then.result?.status ?? then.error })}`);
    }

    // The record of the in-place lock cannot be written, and by then the lock
    // is not the file this run opened (removed by hand, taken by another
    // writer), or cannot be compared with it: it is not removed. Unchecked,
    // it stays on record with the journal kept.
    {
      const [realRename, realFstat] = [fsCjs.renameSync, fsCjs.fstatSync];
      const refuseRecord = async ({ swap, blindFstat }) => {
        let refused = 0;
        fsCjs.linkSync = function (from, to) {
          if (/[\\/]index\.lock$/.test(String(to))) throw Object.assign(new Error('ENOTSUP: operation not supported, link'), { code: 'ENOTSUP' });
          return realLink.apply(this, arguments);
        };
        fsCjs.renameSync = function (from, to) {
          if (/[\\/]journal\.json$/.test(String(to)) && existsSync(indexLock) && refused === 0) {
            refused++;
            if (swap) {
              fsCjs.unlinkSync(indexLock);
              writeFileSync(indexLock, 'another writer');
            }
            throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
          }
          return realRename.apply(this, arguments);
        };
        fsCjs.fstatSync = function () {
          if (blindFstat && refused > 0) throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' });
          return realFstat.apply(this, arguments);
        };
        syncBuiltinESMExports();
        try {
          seed();
          const out = await txn();
          return { result: out.result, refused, lock: existsSync(indexLock) ? read(indexLock) : null, record: webLib.readWebJournal(ctx)?.indexLock ?? null };
        } finally {
          [fsCjs.linkSync, fsCjs.renameSync, fsCjs.fstatSync] = [realLink, realRename, realFstat];
          syncBuiltinESMExports();
        }
      };
      const swapped = await refuseRecord({ swap: true, blindFstat: false });
      rmSync(indexLock, { force: true });
      const swappedThen = webLib.readWebJournal(ctx) === null ? 'settled' : (recoverWith().result?.status ?? 'threw');
      const blind = await refuseRecord({ swap: false, blindFstat: true });
      rmSync(indexLock, { force: true });
      const blindThen = recoverWith();
      if (swapped.refused === 1 && swapped.lock === 'another writer' && ['settled', 'restored'].includes(swappedThen)
        && blind.refused === 1 && blind.result.status === 'unrecovered' && /could be neither recorded .* nor checked before it was released \(EIO/.test(blind.result.reason)
        && blind.lock !== null && blind.record?.path === indexLock && restoredWell(blindThen)) {
        pass('an in-place index.lock whose record fails: another writer\'s lock in its place is left, and one that cannot be compared stays on record with the journal kept');
      } else fail(`in-place lock, record failing: ${JSON.stringify({ swapped, swappedThen, blind, blindThen: blindThen.result?.status ?? blindThen.error })}`);
    }

    // Killed holding such a lock: nothing proves it is the update's, so
    // recover-web never removes it. It keeps the journal and stops on the lock
    // instead of reporting a recovery that leaves git unable to write the
    // index; once the lock is removed by hand, it finishes. Two kills: right
    // after the lock is created (before it is recorded, and before the index
    // write is marked), and later, as HEAD moved.
    for (const [when, point, at] of [
      ['right after it was created', { noLinks: true, afterOpen: 'index.lock' }, (landed) => landed?.opened === 'index.lock'],
      ['as HEAD moved', { noLinks: true, afterGit: 'update-ref' }, (landed) => landed?.git === 'update-ref'],
    ]) {
      seed();
      rmSync(reachedFile, { force: true });
      let landed = null;
      let journal = null;
      let lockAtCrash = false;
      let refused = null;
      let add = null;
      let then = null;
      try {
        const crash = spawnSync(process.execPath, ['-e', crashScript(point)], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
        try { landed = JSON.parse(read(reachedFile)); } catch { /* not reached */ }
        journal = webLib.readWebJournal(ctx);
        lockAtCrash = crash.status !== 0 && existsSync(indexLock);
        refused = recoverWith();
        add = spawnSync('git', ['add', '--', 'web/package.json'], { cwd: repo, env: gitEnv, encoding: 'utf-8' });
      } finally {
        const kept = existsSync(indexLock) && webLib.readWebJournal(ctx) !== null;
        rmSync(indexLock, { force: true });
        rmSync(reachedFile, { force: true });
        then = recoverWith();
        if (at(landed) && lockAtCrash && journal?.indexLock && unresolved(refused) && add?.status !== 0 && kept && restoredWell(then) && ownNames().length === 0) {
          pass(`an index.lock taken in place, killed ${when}: recover-web leaves it, keeps the journal and says so; it finishes once the lock is removed`);
        } else fail(`direct index.lock, killed ${when}: ${JSON.stringify({ landed, lock: journal?.indexLock, lockAtCrash, refused: refused?.result?.status ?? refused?.error, add: add?.status, kept, then: then.result?.status ?? then.error })}`);
      }
    }
  }
  {
    // The journal's lock record becomes two paths recovery removes: it is held
    // to an index.lock and, beside it, a name the updater makes for it; and
    // the lock must be this checkout's.
    const journal = { version: 1, run: runName, phase: 'committing', source: target, headBefore: v1Sha, hadWeb: true, carried: [], ignoredCollisions: [], service: { running: false } };
    const gitDir = join(repo, '.git');
    const lockRecord = (indexLockRecord) => webLib.journalProblem({ ...journal, indexLock: indexLockRecord });
    const good = [
      { path: join(gitDir, 'alternate-index.lock'), ino: '1', own: join(gitDir, 'career-ops-index-lock-123-0a1b2c') },
      { path: join(gitDir, 'index.lock'), ino: '1' },
      { path: join(gitDir, 'index.lock'), ino: '1', own: join(gitDir, 'career-ops-index-lock-123-0a1b2c') },
    ].map(lockRecord);
    const bad = [
      'index.lock',
      { path: join(gitDir, 'config') },
      { path: join(gitDir, '.lock') },
      { path: 'index.lock' },
      { path: join(gitDir, 'index.lock'), own: join(gitDir, 'config') },
      { path: join(gitDir, 'index.lock'), own: join(repo, 'career-ops-index-lock-123-0a1b2c') },
      { path: join(gitDir, 'index.lock'), own: join(gitDir, 'career-ops-index-lock-123-0a1b2c.bak') },
      { path: join(gitDir, 'index.lock'), own: 'career-ops-index-lock-123-0a1b2c' },
    ].map(lockRecord);
    // A well-formed record that names another folder's index.lock: nothing
    // there is removed, and recovery stops with the journal kept.
    interrupted();
    for (const name of ownNames()) rmSync(join(gitDir, name), { force: true });
    rmSync(indexLock, { force: true });
    const elsewhere = join(base, 'elsewhere-git');
    mkdirSync(elsewhere, { recursive: true });
    const strayLock = join(elsewhere, 'index.lock');
    const strayOwn = join(elsewhere, 'career-ops-index-lock-123-0a1b2c');
    writeFileSync(strayLock, '');
    if (hardLinks) fsCjs.linkSync(strayLock, strayOwn);
    else writeFileSync(strayOwn, '');
    const crashed = JSON.parse(read(journalPath()));
    writeFileSync(journalPath(), `${JSON.stringify({ ...crashed, indexLock: { path: strayLock, ino: '1', own: strayOwn } })}\n`);
    const misdirected = recoverWith();
    const untouchedElsewhere = existsSync(strayLock) && existsSync(strayOwn);
    writeFileSync(journalPath(), `${JSON.stringify({ ...crashed, indexLock: undefined })}\n`);
    const then = recoverWith();
    rmSync(elsewhere, { recursive: true, force: true });
    if (good.every((problem) => problem === '') && bad.every((problem) => /index lock record/.test(problem))
      && /which is not this checkout's/.test(misdirected.error) && untouchedElsewhere && restoredWell(then)) {
      pass('a journal whose lock record names anything but this checkout\'s index.lock and an updater-made name beside it is refused, with nothing removed');
    } else fail(`lock record validation: ${JSON.stringify({ good, bad, misdirected: misdirected.result?.status ?? misdirected.error, untouchedElsewhere, then: then.result?.status ?? then.error })}`);
  }
  if (hardLinks) {
    // GIT_INDEX_FILE: git's index, and so its lock, is at another path. The
    // run killed holding `alternate-index.lock` recorded that path; recovery
    // accepts it when it is the lock of the index git uses now, and refuses it
    // (nothing removed) when it is not.
    seed();
    const alternate = join(repo, '.git', 'alternate-index');
    const alternateLock = `${alternate}.lock`;
    cpSync(join(repo, '.git', 'index'), alternate);
    rmSync(reachedFile, { force: true });
    const crash = spawnSync(process.execPath, ['-e', crashScript({ afterGit: 'update-ref' })], {
      cwd: repo, env: { ...gitEnv, CO_TEST_GIT_INDEX_FILE: alternate }, encoding: 'utf-8', timeout: 60_000,
    });
    const journal = webLib.readWebJournal(ctx);
    const held = crash.status !== 0 && existsSync(alternateLock) && journal?.indexLock?.path?.endsWith('alternate-index.lock');
    const otherIndex = recoverWith();
    const leftAlone = existsSync(alternateLock) && webLib.readWebJournal(ctx) !== null;
    const sameIndex = recoverWith({ env: { ...gitEnv, GIT_INDEX_FILE: alternate } });
    const released = !existsSync(alternateLock);
    rmSync(alternate, { force: true });
    rmSync(alternateLock, { force: true });
    if (held && /which is not this checkout's/.test(otherIndex.error) && leftAlone && restoredWell(sameIndex) && released && ownNames().length === 0) {
      pass('an index at another path (GIT_INDEX_FILE): its lock is recorded, removed by recover-web under the same setting, and refused untouched under another');
    } else fail(`alternate index lock: ${JSON.stringify({ status: crash.status, lock: journal?.indexLock, held, otherIndex: otherIndex.result?.status ?? otherIndex.error, leftAlone, sameIndex: sameIndex.result?.status ?? sameIndex.error, released, stderr: crash.stderr.slice(-300) })}`);
  }
  {
    // win32: the dashboard task's state cannot be read.
    const { before, snapshot } = interrupted();
    const r = recoverWith({
      platform: 'win32',
      run: (command, args) => (command === 'powershell.exe' && args.at(-1).includes('recurring scan')
        ? { status: 0, stdout: 'none\r\n', stderr: '' }
        : { status: 1, stdout: '', stderr: 'Get-ScheduledTask : Access is denied.' }),
    });
    if (/dashboard service is running cannot be told/.test(r.error) && /Nothing was changed/.test(r.error) && snapshot() === before) {
      pass('recover-web when the dashboard service\'s state cannot be read: refused before anything moved, journal kept');
    } else fail(`recover with an unreadable service: ${JSON.stringify({ ...r, same: snapshot() === before })}`);
  }
  {
    // The service is running and will not stop.
    const { filesBefore, files } = interrupted();
    const r = recoverWith({
      service: 'running',
      run: (command, args) => (args[0] === 'print' ? { status: 0, stdout: loadedHere, stderr: '' } : { status: 5, stdout: '', stderr: 'Boot-out failed: 5' }),
    });
    const owed = webLib.readWebJournal(ctx)?.service?.running === true;
    if (/could not stop the dashboard service/.test(r.error) && files() === filesBefore && owed) {
      pass('recover-web when the running dashboard service will not stop: refused before anything moved, the start owed kept in the journal');
    } else fail(`recover with a service that will not stop: ${JSON.stringify({ ...r, same: files() === filesBefore, owed })}`);
  }
  {
    // A scheduled scan holds the runner lock.
    const { before, snapshot } = interrupted();
    const lockDir = webLib.scheduledRunnerLockDir({ dataRoot: repo, env: {} });
    mkdirSync(dirname(lockDir), { recursive: true });
    const { tryAcquireDirLockSync, releaseOrWarn } = await import(pathToFileURL(join(ROOT, 'lib', 'dir-lock.mjs')).href);
    const lock = tryAcquireDirLockSync(lockDir, { owner: { holder: 'test scan' } });
    const r = recoverWith();
    const unchanged = snapshot() === before;
    releaseOrWarn(lock);
    const after = recoverWith();
    if (lock && /A scheduled scan is running/.test(r.error) && unchanged && restoredWell(after) && !existsSync(lockDir)) {
      pass('recover-web while a scheduled scan runs: refused before anything moved; recovers once the scan has ended, lock released');
    } else fail(`recover during a scan: ${JSON.stringify({ lock: !!lock, error: r.error, unchanged, after: after.result?.status, lockLeft: existsSync(lockDir) })}`);
    rmSync(join(repo, 'data'), { recursive: true, force: true });
  }
  {
    // Processes cannot be listed: refused, with the way to restore by hand.
    const { before, snapshot, runDir } = interrupted();
    const r = recoverWith({ processDirs: () => ({ unknown: 'lsof could not list processes (spawnSync lsof ENOENT)' }) });
    if (/cannot be told: lsof could not list/.test(r.error) && r.error.includes(join(runDir, 'previous')) && snapshot() === before) {
      pass('recover-web when running processes cannot be listed: refused before anything moved, naming the previous web/');
    } else fail(`recover with unknown processes: ${JSON.stringify({ ...r, same: snapshot() === before })}`);
  }
  if (process.platform === 'darwin' || process.platform === 'linux') {
    // A real process working in web/ (an orphaned npm build, or a dashboard run
    // by hand): recovery refuses while it runs, and goes ahead once it ends.
    const { before, snapshot } = interrupted();
    const busy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: join(repo, 'web'), stdio: 'ignore' });
    const listCtx = webLib.createWebUpdateContext({ root: repo, dataRoot: repo, env: gitEnv, locallyModified: () => [], log: () => {}, warn: () => {} });
    let seen = false;
    for (let i = 0; i < 50 && !seen; i++) {
      await new Promise((done) => setTimeout(done, 100));
      const found = webLib.processesUsing(listCtx, [join(repo, 'web')]);
      seen = 'pids' in found && found.pids.includes(busy.pid);
    }
    const r = recoverWith({ processDirs: listCtx.processDirs });
    const unchanged = snapshot() === before;
    busy.kill('SIGKILL');
    await new Promise((done) => busy.once('exit', done));
    const after = recoverWith({ processDirs: listCtx.processDirs });
    if (seen && r.error.includes(`${busy.pid}`) && /working in web\//.test(r.error) && unchanged && restoredWell(after)) {
      pass(`recover-web with a process working in web/ (${process.platform === 'linux' ? '/proc' : 'lsof'}): refused while it runs, restored once it ended`);
    } else fail(`recover with a process in web/: ${JSON.stringify({ seen, error: r.error, unchanged, after: after.result?.status })}`);
  } else {
    pass('recover-web with a real process in web/: not run on this platform (Windows refuses to rename a directory in use)');
  }
  {
    // Cleaning up after a finished update leaves web/ alone, so a running
    // dashboard on the new web/ is not stopped for it.
    seed();
    await txn();
    const updatedHead = repoHead();
    const runDir = join(webLib.webUpdateDir(ctx), runName);
    mkdirSync(join(runDir, 'previous'), { recursive: true });
    putJournal({ phase: 'done', newCommit: updatedHead });
    const r = recoverWith({ service: 'running' });
    if (r.result?.status === 'finished' && !r.events.some((e) => /bootout|bootstrap/.test(e)) && !existsSync(runDir) && repoWeb() === targetWeb) {
      pass('recover-web after a finished update: cleans up without stopping the dashboard running on the new web/');
    } else fail(`finish forward with a running service: ${JSON.stringify(r)}`);
  }
  {
    // A finished update whose web/ has gone missing: the previous tree may be
    // the only copy left, so it is kept rather than deleted.
    seed();
    const runDir = join(webLib.webUpdateDir(ctx), runName);
    mkdirSync(runDir, { recursive: true });
    renameSync(join(repo, 'web'), join(runDir, 'previous'));
    putJournal({ phase: 'done' });
    const r = recoverWith();
    if (r.result?.status === 'finished' && existsSync(join(runDir, 'previous', 'notes.md')) && r.warnings.some((w) => /web\/ is missing/.test(w))) {
      pass('web/ missing when the run folder is cleaned up: its copy of web/ is kept, and said so');
    } else fail(`missing web/ at cleanup: ${JSON.stringify(r)} previous=${existsSync(join(runDir, 'previous'))}`);
  }
  {
    // Windows reads no process list: recovery goes ahead (Windows itself
    // refuses to rename a folder in use), and no lock or service is left held.
    interrupted();
    const r = recoverWith({ processDirs: () => ({ unchecked: 'Windows keeps a directory in use from being renamed' }) });
    if (restoredWell(r)) pass('recover-web where no process list is read (Windows): restores, relying on the rename refusal');
    else fail(`recover with an unchecked process list: ${JSON.stringify(r)}`);
  }
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    // The restore's first rename is refused (on Windows: a program working in
    // web/). HEAD must not have moved: files go back first, the commit last.
    const { before, snapshot, runDir } = interrupted();
    chmodSync(runDir, 0o555);
    const r = recoverWith();
    chmodSync(runDir, 0o755);
    const unchanged = snapshot() === before;
    const after = recoverWith();
    if (r.error && unchanged && restoredWell(after)) {
      pass('a restore stopped by a refused rename: HEAD, web/ and the journal left together as they were; the next run restores');
    } else fail(`refused rename: ${JSON.stringify({ error: r.error, unchanged, after: after.result?.status })}`);
  }
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    // The dashboard was not running when the update was interrupted but is
    // now: recovery stops it, and the restore then fails (a run folder it
    // cannot rename out of, as above: root and Windows rename it anyway). The start that stop
    // made owed is in the journal, so the next recovery makes it once web/ is
    // back, even with the service found stopped.
    const { runDir } = interrupted();
    chmodSync(runDir, 0o555);
    const r = recoverWith({ service: 'running' });
    chmodSync(runDir, 0o755);
    const owed = webLib.readWebJournal(ctx)?.service?.running === true;
    const after = recoverWith({ service: 'stopped' });
    if (r.error && /left stopped/.test(r.error) && r.state() === 'stopped' && owed && restoredWell(after) && after.state() === 'running') {
      pass('a dashboard stopped by a recovery that then failed: the start owed is in the journal, and the next recovery makes it');
    } else fail(`owed start across a failed recovery: ${JSON.stringify({ error: r.error, state: r.state(), owed, after: after.result?.status ?? after.error, afterState: after.state() })}`);
  }
  {
    // No web/ before the update and the build fails: the failed new tree is
    // not mistaken for the only copy of web/.
    seed();
    git(repo, 'rm', '-r', '-q', 'web');
    git(repo, 'commit', '-q', '-m', 'no web');
    rmSync(join(repo, 'web'), { recursive: true, force: true });
    const noWeb = repoHead();
    const { result, warnings } = await txn({ npmFail: 'ci' });
    if (result.status === 'rolled-back' && repoHead() === noWeb && !existsSync(join(repo, 'web')) && !warnings.some((w) => /web\/ is missing/.test(w))
      && webLib.leftoverRunDirs(ctx).length === 0) {
      pass('no web/ before, build failed: undone, and the failed new tree removed rather than kept as "the only copy"');
    } else fail(`no web/ and a failed build: ${JSON.stringify({ result, warnings, left: webLib.leftoverRunDirs(ctx) })}`);
  }
  git(repo, 'reset', '-q', '--hard', v1Sha);
  {
    // Run folders with no journal (it was lost or removed by hand): recover-web
    // lists them and deletes nothing.
    seed();
    const runDir = join(webLib.webUpdateDir(ctx), runName);
    mkdirSync(join(runDir, 'previous'), { recursive: true });
    writeFileSync(join(runDir, 'previous', 'only-copy.md'), 'mine\n');
    const r = recoverWith();
    if (r.result?.status === 'none' && r.result.leftovers?.includes(runDir) && read(join(runDir, 'previous', 'only-copy.md')) === 'mine\n') {
      pass('run folders with no journal: listed by recover-web, nothing deleted');
    } else fail(`leftover run folder: ${JSON.stringify(r)}`);
  }
  {
    // A change only in the index: the disk already matches the target, but
    // replacing web/ would reset the staged entry, so the update defers.
    seed();
    write('web/src/a.ts', 'staged edit\n');
    git(repo, 'add', 'web/src/a.ts');
    write('web/src/a.ts', git(repo, 'show', `${target}:web/src/a.ts`) + '\n');
    const { result } = await txn();
    const staged = git(repo, 'show', ':web/src/a.ts');
    if (result.status === 'deferred' && result.plan?.localChanges?.includes('web/src/a.ts') && staged === 'staged edit' && repoHead() === v1Sha) {
      pass('a change staged under web/ that the disk no longer shows: the update defers and the index keeps it');
    } else fail(`staged-only change: ${JSON.stringify({ result, staged })}`);
    git(repo, 'reset', '-q', '--', 'web/src/a.ts');
  }
  {
    // A deletion staged in the index defers like any staged change; a file
    // only missing on disk, with nothing staged, is repaired by the update.
    seed();
    git(repo, 'rm', '-q', 'web/src/a.ts');
    const deferred = webLib.planWebUpdate(ctx, target);
    // Unstaged again: the file is now only missing on disk.
    git(repo, 'reset', '-q', '--', 'web/src/a.ts');
    rmSync(join(repo, 'web', 'src', 'a.ts'), { force: true });
    const repaired = webLib.planWebUpdate(ctx, target);
    git(repo, 'checkout', '-q', '--', 'web/src/a.ts');
    if (deferred.action === 'blocked' && deferred.localChanges.includes('web/src/a.ts') && repaired.action === 'ready' && !repaired.localChanges.includes('web/src/a.ts')) {
      pass('a deletion staged under web/ defers the update; a file only missing on disk is repaired');
    } else fail(`staged deletion: ${JSON.stringify({ deferred: [deferred.action, deferred.localChanges], repaired: [repaired.action, repaired.localChanges] })}`);
  }
  {
    // A rename staged in the index (git mv a b) removes its origin from the
    // index: where the target still ships the origin, the update defers, even
    // though the destination matches what the target ships.
    seed();
    const idx = join(base, `rename-target-index-${process.pid}`);
    const env = { ...gitEnv, GIT_INDEX_FILE: idx };
    const run = (...args) => {
      const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf-8' });
      if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    run('read-tree', target);
    const headBlob = git(repo, 'rev-parse', 'HEAD:web/src/a.ts');
    run('update-index', '--add', '--cacheinfo', `100644,${headBlob},web/src/b.ts`);
    const renameTarget = git(repo, 'commit-tree', run('write-tree'), '-p', target, '-m', 'target that also ships b.ts');
    rmSync(idx, { force: true });
    git(repo, 'mv', 'web/src/a.ts', 'web/src/b.ts');
    const plan = webLib.planWebUpdate(ctx, renameTarget);
    git(repo, 'reset', '-q', '--', 'web/src/a.ts', 'web/src/b.ts');
    rmSync(join(repo, 'web', 'src', 'b.ts'), { force: true });
    git(repo, 'checkout', '-q', '--', 'web/src/a.ts');
    if (plan.action === 'blocked' && plan.localChanges.includes('web/src/a.ts')) {
      pass('a rename staged under web/: its origin counts as a local change, so the update defers instead of putting it back');
    } else fail(`staged rename: ${JSON.stringify({ action: plan.action, localChanges: plan.localChanges, reason: plan.reason })}`);
  }
  {
    // A rollback to a backup with no web/: reported, never treated as "nothing to do".
    seed();
    const emptyTree = git(repo, 'hash-object', '-t', 'tree', '-w', '--stdin');
    const noWeb = git(repo, 'commit-tree', emptyTree, '-m', 'backup without web/');
    const rollbackPlan = webLib.planWebUpdate(ctx, noWeb, { rollback: true });
    const updatePlan = webLib.planWebUpdate(ctx, noWeb);
    if (rollbackPlan.action === 'blocked' && /the backup has no web\//.test(rollbackPlan.reason) && updatePlan.action === 'none') {
      pass('rollback to a backup without web/: blocked with the reason (an update to such a target still leaves web/ alone)');
    } else fail(`backup without web/: ${JSON.stringify({ rollbackPlan, updatePlan })}`);
  }
  {
    // An earlier run stopped the dashboard and was killed after its journal
    // went, before the start: recover-web starts it, and only that.
    seed();
    const record = join(webLib.webUpdateDir(ctx), 'restart-pending.json');
    mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
    writeFileSync(record, JSON.stringify({ version: 1, run: 'run-x', manager: 'launchd' }));
    const r = recoverWith({ service: 'stopped' });
    if (r.result?.status === 'restarted' && r.result.restarted && r.state() === 'running' && !existsSync(record) && repoHead() === v1Sha) {
      pass('recover-web with no journal but a start still owed: starts the dashboard and clears the record');
    } else fail(`owed restart via recover-web: ${JSON.stringify({ ...r, record: existsSync(record) })}`);

    // The same record, found by the next --include-web run instead.
    seed();
    mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
    writeFileSync(record, JSON.stringify({ version: 1, run: 'run-x', manager: 'launchd' }));
    const next = await txn({ service: 'stopped' });
    if (updatedTo(next.result) && next.state() === 'running' && !existsSync(record)) {
      pass('the next --include-web run starts a dashboard an interrupted run still owed, and clears the record');
    } else fail(`owed restart via the next run: ${JSON.stringify({ result: next.result, state: next.state(), record: existsSync(record) })}`);

    // Unreadable record: a restart is owed all the same.
    seed();
    mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
    writeFileSync(record, '{ trunc');
    const garbled = recoverWith({ service: 'stopped' });
    if (garbled.result?.status === 'restarted' && garbled.state() === 'running' && !existsSync(record)) {
      pass('an unreadable restart record still gets the dashboard started');
    } else fail(`garbled restart record: ${JSON.stringify(garbled)}`);

    // A run that a scan defers still makes the start an earlier run owed. When
    // that start fails, the record stays and the report names recover-web.
    seed();
    mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
    writeFileSync(record, JSON.stringify({ version: 1, run: 'run-x', manager: 'launchd' }));
    const { tryAcquireDirLockSync, releaseOrWarn } = await import(pathToFileURL(join(ROOT, 'lib', 'dir-lock.mjs')).href);
    const scan = tryAcquireDirLockSync(webLib.scheduledRunnerLockDir(ctx), { staleMs: 60_000, createParent: true, owner: { holder: 'scan' } });
    const deferred = await txn({ service: 'stopped', startFail: true });
    if (scan) releaseOrWarn(scan);
    const { reportWebResult } = await import(pathToFileURL(join(ROOT, 'update-system.mjs')).href);
    const lines = [];
    const [log, err] = [console.log, console.error];
    console.log = (line) => lines.push(String(line));
    console.error = (line) => lines.push(String(line));
    let ok;
    try {
      ok = reportWebResult(deferred.result);
    } finally {
      [console.log, console.error] = [log, err];
    }
    if (deferred.result.status === 'deferred' && /Bootstrap failed/.test(deferred.result.serviceError || '') && existsSync(record) && untouched()
      && ok === false && lines.some((l) => /could not be started again: .*Bootstrap failed/.test(l)) && lines.some((l) => /node update-system\.mjs recover-web/.test(l))) {
      pass('a deferred run whose owed dashboard start fails: the record is kept and the report names recover-web');
    } else fail(`deferred run with a failed owed start: ${JSON.stringify({ result: deferred.result, record: existsSync(record), ok, lines })}`);
  }
  {
    // The start command returns but the dashboard does not come up: the owed
    // start is kept, so the next recover-web tries again.
    seed();
    const record = join(webLib.webUpdateDir(ctx), 'restart-pending.json');
    mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
    writeFileSync(record, JSON.stringify({ version: 1, run: 'run-x', manager: 'launchd' }));
    const r = recoverWith({
      service: 'stopped',
      run: (command, args) => (args[0] === 'print' ? { status: 113, stdout: '', stderr: 'not found' } : { status: 0, stdout: '', stderr: '' }),
    });
    if (r.result?.status === 'restarted' && /not running/.test(r.result.serviceError || '') && existsSync(record)) {
      pass('a start command that returns while the dashboard stays stopped: reported, and the owed start is kept for the next try');
    } else fail(`unconfirmed start: ${JSON.stringify({ ...r, record: existsSync(record) })}`);
    // Loaded but never running (launchd reports the job, not in state running):
    // no second start, and the record is kept.
    const stuck = recoverWith({
      service: 'stopped',
      run: (command, args) => (args[0] === 'print' ? { status: 0, stdout: loadedHere.replace('state = running', 'state = not running'), stderr: '' } : { status: 0, stdout: '', stderr: '' }),
    });
    if (stuck.result?.status === 'restarted' && /has not started/.test(stuck.result.serviceError || '') && existsSync(record)) {
      pass('a dashboard that stays about to run and never runs: reported, and the owed start is kept');
    } else fail(`transitional state: ${JSON.stringify({ ...stuck, record: existsSync(record) })}`);
    rmSync(record, { force: true });
  }
  {
    // A start owed to a dashboard that is gone: uninstalled, or the per-user
    // service now runs another checkout's web/. No start can settle it, so the
    // record is dropped with a note, and recover-web succeeds.
    const otherHome = join(base, 'tx-home-other');
    mkdirSync(join(otherHome, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(join(otherHome, 'Library', 'LaunchAgents', 'io.career-ops.web.plist'),
      `<dict><key>WorkingDirectory</key><string>${xmlEscape(join(base, 'other-checkout', 'web'))}</string></dict>\n`);
    for (const [label, home] of [['uninstalled', withoutPlist], ['now another checkout\'s', otherHome]]) {
      seed();
      const record = join(webLib.webUpdateDir(ctx), 'restart-pending.json');
      mkdirSync(webLib.webUpdateDir(ctx), { recursive: true });
      writeFileSync(record, JSON.stringify({ version: 1, run: 'run-x', manager: 'launchd' }));
      const r = recoverWith({ service: 'stopped', home });
      if (r.result?.status === 'restarted' && !r.result.serviceError && !r.result.restarted && r.result.dropped === true && !existsSync(record)
        && !r.events.includes('launchctl bootstrap') && r.warnings.some((w) => /Dropped the dashboard start/.test(w))) {
        pass(`a start owed to a dashboard that is ${label}: the record is dropped with a note, nothing is started, and recover-web succeeds`);
      } else fail(`owed start, dashboard ${label}: ${JSON.stringify({ ...r, record: existsSync(record) })}`);
    }
  }
  {
    // A git add between the undo's comparison and its index reset: the undo
    // holds index.lock across both, so git refuses it and nothing is replaced.
    seed();
    const crash = crashAtIndexRename();
    if (crash.status === 0 || !webLib.readWebJournal(ctx)) throw new Error(`the update was not interrupted: ${crash.stderr.slice(-300)}`);
    write('late.txt', 'mine\n');
    let add = null;
    const r = recoverWith({ gitRaw: (real) => (...args) => {
      const out = real(...args);
      if (args[0] === 'diff' && args.includes('--cached') && add === null) {
        add = spawnSync('git', ['add', 'late.txt'], { cwd: repo, env: gitEnv, encoding: 'utf-8' });
      }
      return out;
    } });
    if (add && add.status !== 0 && /index\.lock/.test(add.stderr) && r.result?.status === 'restored' && repoHead() === v1Sha
      && indexWebVs(v1Sha) === '' && !existsSync(join(repo, '.git', 'index.lock')) && !git(repo, 'ls-files', '--', 'late.txt')
      && read(join(repo, 'late.txt')) === 'mine\n') {
      pass('recover-web: a git add between the index comparison and its reset is refused (index.lock held), and the index is put back');
    } else fail(`git add during the undo: ${JSON.stringify({ add: add && { status: add.status, stderr: add.stderr.slice(0, 200) }, r: r.result?.status ?? r.error })}`);
    rmSync(join(repo, 'late.txt'), { force: true });
  }
  {
    // The dashboard is uninstalled while the update runs: the start the update
    // owed has nothing left to start, and the update does not say it made one.
    seed();
    const plist = join(withPlist, 'Library', 'LaunchAgents', 'io.career-ops.web.plist');
    const mine = read(plist);
    const logs = [];
    let r;
    try {
      r = await txn({ service: 'running', onStop: () => rmSync(plist), prepare: (c) => { c.log = (line) => logs.push(line); } });
    } finally {
      writeFileSync(plist, mine);
    }
    if (updatedTo(r.result) && !r.result.serviceError && r.events.includes('launchctl bootout') && !r.events.includes('launchctl bootstrap')
      && logs.some((l) => /Stopped the dashboard service/.test(l)) && !logs.some((l) => /Started the dashboard service again/.test(l))
      && r.warnings.some((w) => /Dropped the dashboard start/.test(w)) && webLib.readRestartPending(ctx) === null) {
      pass('a dashboard uninstalled during the update: the owed start is dropped with a note, and the update does not report a start it did not make');
    } else fail(`dashboard gone during the update: ${JSON.stringify({ result: r.result, events: r.events, logs, warnings: r.warnings })}`);
  }
  {
    // A commit made between the undo's HEAD move and its index reset: HEAD is
    // read again under index.lock, and the index that commit left is not reset
    // to the previous web/ under it.
    seed();
    crashAtIndexRename();
    let mine = null;
    const r = recoverWith({ git: (real) => (...args) => {
      const out = real(...args);
      if (args[0] === 'update-ref' && mine === null) {
        mine = spawnSync('git', ['commit', '-q', '--allow-empty', '--no-verify', '-m', 'mine'], { cwd: repo, env: gitEnv, encoding: 'utf-8' });
      }
      return out;
    } });
    const head = repoHead();
    if (mine?.status === 0 && r.result?.status === 'restored' && head !== v1Sha && git(repo, 'rev-parse', `${head}^`) === v1Sha
      && indexWebVs(head) === '' && r.warnings.some((w) => /HEAD moved on to /.test(w) && w.includes(head))
      && !existsSync(join(repo, '.git', 'index.lock')) && webLib.readWebJournal(ctx) === null) {
      pass('recover-web: a commit made after the undo moved HEAD back is seen under index.lock, and the index is not reset under it');
    } else fail(`commit during the undo: ${JSON.stringify({ mine: mine && { status: mine.status, stderr: mine.stderr.slice(0, 200) }, head, staged: indexWebVs(head), r: r.result?.status ?? r.error, warnings: r.warnings })}`);
  }
  {
    // HEAD is put back but the index cannot be reset (another git command
    // holds index.lock): the journal stays, and the next run finishes the reset.
    seed();
    const crash = crashAtIndexRename();
    const crashed = webLib.readWebJournal(ctx);
    if (crash.status === 0 || !crashed) throw new Error(`the update was not interrupted: ${crash.stderr.slice(-300)}`);
    const runDir = join(webLib.webUpdateDir(ctx), crashed.run);
    const indexLock = join(repo, '.git', 'index.lock');
    // Taken by a git command once the undo has moved HEAD back.
    const r = recoverWith({ git: (real) => (...args) => {
      const out = real(...args);
      if (args[0] === 'update-ref') writeFileSync(indexLock, '');
      return out;
    } });
    const lockLeft = existsSync(indexLock);
    rmSync(indexLock, { force: true });
    const kept = webLib.readWebJournal(ctx);
    const midway = lockLeft && /index's web\/ entries could not be reset \(another git command is writing the index .*that lock is stale: remove it/.test(r.error)
      && kept?.indexRestore === true && kept.indexLock === undefined && repoHead() === v1Sha && repoDiskIs(v1Web);
    const after = recoverWith();
    const indexClean = spawnSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--', 'web/'], { cwd: repo, env: gitEnv }).status === 0;
    if (midway && restoredWell(after) && indexClean && !existsSync(runDir)) {
      pass('recover-web whose index reset fails: files and HEAD back, journal kept; the next run resets the index and finishes');
    } else fail(`index reset failure: ${JSON.stringify({ error: r.error, kept: kept && { phase: kept.phase, indexRestore: kept.indexRestore }, head: repoHead() === v1Sha, after: after.result?.status ?? after.error, indexClean })}`);
  }
  {
    // HEAD cannot be moved back (another git command holds the branch's ref
    // lock): the files are restored, the journal stays, and the next run,
    // with the lock gone, moves HEAD back and finishes.
    seed();
    const crash = crashAtIndexRename();
    const crashed = webLib.readWebJournal(ctx);
    if (crash.status === 0 || !crashed) throw new Error(`the update was not interrupted: ${crash.stderr.slice(-300)}`);
    const webCommit = repoHead();
    const branch = spawnSync('git', ['symbolic-ref', 'HEAD'], { cwd: repo, env: gitEnv, encoding: 'utf-8' }).stdout.trim();
    const refLock = join(repo, '.git', ...branch.split('/')) + '.lock';
    writeFileSync(refLock, '');
    const r = recoverWith();
    rmSync(refLock, { force: true });
    const kept = webLib.readWebJournal(ctx);
    const midway = /HEAD is still the web\/ update commit .* could not be moved back/.test(r.error || '') && Boolean(kept) && webCommit !== v1Sha && repoHead() === webCommit;
    const after = recoverWith();
    if (midway && restoredWell(after) && repoHead() === v1Sha) {
      pass('recover-web that cannot move HEAD back: journal kept; the next run moves HEAD back and finishes');
    } else fail(`HEAD move failure: ${JSON.stringify({ error: r.error, result: r.result, kept: Boolean(kept), head: repoHead(), webCommit, v1Sha, after: after.result?.status ?? after.error })}`);
  }
  {
    // The undo cannot be recorded before HEAD moves (the journal write fails):
    // HEAD is left on the web/ commit, the journal stays, and the next run,
    // able to write it, records the undo, moves HEAD back and finishes.
    seed();
    const crash = crashAtIndexRename();
    const crashed = webLib.readWebJournal(ctx);
    if (crash.status === 0 || !crashed) throw new Error(`the update was not interrupted: ${crash.stderr.slice(-300)}`);
    const webCommit = repoHead();
    // A directory where the journal's temporary file goes makes the write fail,
    // from undoCommit's first look at HEAD on (the files are back by then).
    const blocker = join(webLib.webUpdateDir(ctx), `journal.json.${process.pid}.tmp`);
    const r = recoverWith({ git: (real) => (...args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD' && args.length === 2) mkdirSync(blocker, { recursive: true });
      return real(...args);
    } });
    rmSync(blocker, { recursive: true, force: true });
    const kept = webLib.readWebJournal(ctx);
    const midway = /the undo could not be recorded/.test(r.error || '') && Boolean(kept) && repoHead() === webCommit && webCommit !== v1Sha;
    const after = recoverWith();
    const indexClean = spawnSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--', 'web/'], { cwd: repo, env: gitEnv }).status === 0;
    if (midway && restoredWell(after) && repoHead() === v1Sha && indexClean) {
      pass('recover-web that cannot record the undo before moving HEAD: HEAD and journal kept; the next run moves HEAD back and finishes');
    } else fail(`undo marker write failure: ${JSON.stringify({ error: r.error, result: r.result?.status, kept: Boolean(kept), head: repoHead(), webCommit, v1Sha, after: after.result?.status ?? after.error, indexClean })}`);
  }
  {
    // HEAD is put back but comparing the index with it fails: whether the
    // new web/ is still staged cannot be told, so the journal stays.
    seed();
    const crash = crashAtIndexRename();
    if (crash.status === 0 || !webLib.readWebJournal(ctx)) throw new Error(`the update was not interrupted: ${crash.stderr.slice(-300)}`);
    const r = recoverWith({ gitRaw: (real) => (...args) => {
      if (args[0] === 'diff' && args.includes('--cached')) throw new Error('git diff timed out');
      return real(...args);
    } });
    const kept = webLib.readWebJournal(ctx);
    const midway = /could not be compared with it \(git diff timed out\)/.test(r.error) && kept?.indexRestore === true && repoHead() === v1Sha;
    const after = recoverWith();
    const indexClean = spawnSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--', 'web/'], { cwd: repo, env: gitEnv }).status === 0;
    if (midway && restoredWell(after) && indexClean) {
      pass('recover-web whose index comparison fails: journal kept with the reset owed; the next run compares, resets and finishes');
    } else fail(`index comparison failure: ${JSON.stringify({ error: r.error, kept: kept && { phase: kept.phase, indexRestore: kept.indexRestore }, after: after.result?.status ?? after.error, indexClean })}`);
  }
  {
    // Looking for processes in web/ throws: nothing moves and the scan lock is
    // released. web/ is past the swap (the new tree, unbuilt), so the
    // dashboard stopped for the check stays stopped, its start owed in the
    // journal until web/ is restored.
    const { filesBefore, files } = interrupted();
    const lockDir = webLib.scheduledRunnerLockDir({ dataRoot: repo, env: {} });
    const r = recoverWith({ service: 'running', processDirs: () => { throw new Error('ps table unreadable'); } });
    const owed = webLib.readWebJournal(ctx)?.service?.running === true;
    // The refusal says so: no file moved, but the dashboard is down until
    // recover-web is run again, so it does not say "nothing was changed".
    const saysStopped = /No file was changed\. The dashboard service was stopped for the recovery and stays stopped until recover-web has restored web\//.test(r.error)
      && !/Nothing was changed/.test(r.error) && /run recover-web again, or restore it by hand/.test(r.error);
    if (/cannot be told: looking for them failed \(ps table unreadable\)/.test(r.error) && saysStopped && files() === filesBefore && r.state() === 'stopped' && owed
      && !r.events.includes('launchctl bootstrap') && r.warnings.some((w) => /left stopped: web\/ is not settled/.test(w)) && !existsSync(lockDir)) {
      pass('recover-web whose process check throws past the swap: refused before anything moved, scan lock released, dashboard left stopped with its start owed, and the refusal says it is stopped');
    } else fail(`throwing process check: ${JSON.stringify({ ...r, same: files() === filesBefore, state: r.state(), owed, lockLeft: existsSync(lockDir) })}`);
    const resumed = recoverWith({ service: 'stopped' });
    if (restoredWell(resumed) && resumed.state() === 'running') pass('the next recover-web restores web/ first, then starts the dashboard it owed');
    else fail(`after the refused recovery: ${JSON.stringify({ status: resumed.result?.status, error: resumed.error, state: resumed.state() })}`);
    rmSync(join(repo, 'data'), { recursive: true, force: true });
  }
  {
    // What launchd has loaded for the scan job cannot be told: recovery
    // refuses before it stops or moves anything, and restores once launchd
    // answers.
    const { before, snapshot } = interrupted();
    const r = recoverWith({ service: 'running', scanJob: { status: 1, stdout: '', stderr: 'launchctl did not finish within 180s' } });
    const refusedOk = /Recovery waits: launchctl print did not say whether the scheduled-scan job .* is loaded.*Nothing was changed/.test(r.error ?? '')
      && snapshot() === before && r.state() === 'running' && !r.events.some((e) => /bootout|bootstrap/.test(e));
    const after = recoverWith({ service: 'running' });
    if (refusedOk && restoredWell(after)) pass('recover-web when launchd does not answer about the loaded scan job: refused with nothing stopped or moved, restored once it answers');
    else fail(`recovery with an unknown loaded scan job: ${JSON.stringify({ error: r.error, state: r.state(), events: r.events, after: after.result?.status ?? after.error })}`);
    rmSync(join(repo, 'data'), { recursive: true, force: true });
  }
  {
    // Killed while carrying the user's files out of web/: web/ is the old
    // tree without them. A recovery that stops the dashboard and is then
    // refused leaves it stopped, as past the swap, until web/ is restored.
    // Killed before that (staging), web/ is whole, and the dashboard is
    // started again on the refusal.
    const refusedAt = (rename) => {
      seed();
      rmSync(reachedFile, { force: true });
      const crash = spawnSync(process.execPath, ['-e', crashScript({ rename })], { cwd: repo, env: gitEnv, encoding: 'utf-8', timeout: 60_000 });
      const phase = webLib.readWebJournal(ctx)?.phase;
      const r = recoverWith({ service: 'running', processDirs: () => { throw new Error('ps table unreadable'); } });
      const refused = { killed: crash.status !== 0, phase, error: r.error ?? '', state: r.state(), started: r.events.includes('launchctl bootstrap') };
      const resumed = recoverWith({ service: refused.state });
      return { ...refused, resumed: restoredWell(resumed) && resumed.state() === 'running' };
    };
    const carrying = refusedAt(journalRenamesBefore('carrying') + 2);
    const staging = refusedAt(journalRenamesBefore('carrying'));
    rmSync(join(repo, 'data'), { recursive: true, force: true });
    if (carrying.killed && carrying.phase === 'carrying' && carrying.state === 'stopped' && !carrying.started
      && /No file was changed\. The dashboard service was stopped for the recovery and stays stopped/.test(carrying.error) && carrying.resumed
      && staging.killed && staging.phase === 'staging' && staging.state === 'running' && staging.started && /Nothing was changed/.test(staging.error) && staging.resumed) {
      pass('recover-web refused after stopping the dashboard: left stopped once files were being carried out of web/, started again when web/ was still whole; the next run restores and starts it');
    } else fail(`refused recovery by phase: ${JSON.stringify({ carrying, staging })}`);
  }
  {
    // The update went through but its journal could not be removed: not
    // reported as done (exit 4), and recover-web is named to finish it.
    const { reportWebResult } = await import(pathToFileURL(join(ROOT, 'update-system.mjs')).href);
    const lines = [];
    const [log, err] = [console.log, console.error];
    console.log = (line) => lines.push(String(line));
    console.error = (line) => lines.push(String(line));
    let ok;
    try {
      ok = reportWebResult({ status: 'updated', from: '1.0.0', to: '2.0.0', settleError: 'EPERM: operation not permitted' });
    } finally {
      [console.log, console.error] = [log, err];
    }
    if (ok === false && lines.some((l) => /journal could not be removed/.test(l)) && lines.some((l) => /recover-web/.test(l))) {
      pass('an update whose journal could not be removed: reported as incomplete, with recover-web to finish it');
    } else fail(`unsettled journal report: ${JSON.stringify({ ok, lines })}`);
  }
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    // A journal folder that cannot be read might hold a journal: reported as
    // pending, so apply and rollback stop, never read as "none".
    const { pendingWebUpdateJournal } = await import(pathToFileURL(join(ROOT, 'update-system.mjs')).href);
    seed();
    const dir = webLib.webUpdateDir(ctx);
    mkdirSync(dir, { recursive: true });
    const none = pendingWebUpdateJournal(repo);
    const noneRead = webLib.readWebJournal(ctx);
    chmodSync(dir, 0o000);
    let locked;
    let lockedRead;
    try {
      locked = pendingWebUpdateJournal(repo);
      // recover-web reads it the same way: reported, not "nothing to recover".
      lockedRead = webLib.readWebJournal(ctx);
    } finally {
      chmodSync(dir, 0o755);
    }
    if (none === '' && locked.endsWith('journal.json') && noneRead === null && lockedRead?.unreadable === true && /could not be checked \(EACCES\)/.test(lockedRead.problem)) {
      pass('a web-update folder that cannot be read counts as a pending journal, for apply and rollback and for recover-web alike');
    } else fail(`unreadable journal folder: ${JSON.stringify({ none, locked, noneRead, lockedRead })}`);
  }
  {
    // Another checkout's dashboard is installed: this update leaves it alone.
    seed();
    const plist = join(withPlist, 'Library', 'LaunchAgents', 'io.career-ops.web.plist');
    const mine = read(plist);
    writeFileSync(plist, `<dict><key>WorkingDirectory</key><string>${xmlEscape(join(base, 'elsewhere', 'web'))}</string></dict>\n`);
    const logged = [];
    // What launchd answers about the loaded dashboard job, in place of the stand-in's.
    const launchdSays = (print) => (c) => {
      const answering = c.run;
      c.run = (command, args, opts) => {
        const out = answering(command, args, opts);
        return command === 'launchctl' && args[0] === 'print' && !scanJobQuery(command, args) ? print : out;
      };
    };
    const elsewhereJob = { status: 0, stdout: `\tstate = running\n\tworking directory = ${join(base, 'elsewhere', 'web')}\n`, stderr: '' };
    const { result, events, state } = await txn({ service: 'running', prepare: launchdSays(elsewhereJob) });
    const leftAlone = updatedTo(result) && !events.some((e) => /bootout|bootstrap/.test(e)) && state() === 'running';
    // The loaded job may be this checkout's all the same (an install writes
    // the plist before it unloads the job), and only launchd can say: a query
    // that fails, or a loaded job whose folder it does not give, defers.
    seed();
    const failed = await txn({ service: 'running', prepare: launchdSays({ status: 1, stdout: '', stderr: 'launchctl did not finish within 180s' }) });
    const failedOk = failed.result.status === 'deferred' && /launchctl print failed/.test(failed.result.reason) && untouched();
    seed();
    const folderless = await txn({ service: 'running', prepare: launchdSays({ status: 0, stdout: '\tstate = running\n', stderr: '' }) });
    const folderlessOk = folderless.result.status === 'deferred' && /loaded but does not say which folder it runs in/.test(folderless.result.reason) && untouched();
    writeFileSync(plist, mine);
    // The plist names this checkout, and launchd still does not give the
    // loaded job's folder: the plist is what an install wrote, not what was
    // loaded, so the job may be another checkout's, and a stop by label
    // would reach it. Deferred, with nothing stopped.
    seed();
    const mineFolderless = await txn({ service: 'running', prepare: launchdSays({ status: 0, stdout: '\tstate = running\n', stderr: '' }) });
    if (mineFolderless.result.status === 'deferred' && /loaded but does not say which folder it runs in, so whether/.test(mineFolderless.result.reason)
      && /launchctl bootout gui\/501\/io\.career-ops\.web/.test(mineFolderless.result.reason)
      // The run after that bootout finds no job and starts none: the step that brings the dashboard back is named too.
      && /does not start it, so start it afterwards with `node web\/scripts\/web-service\.mjs install`, run in this checkout$/.test(mineFolderless.result.reason) && untouched()
      && !mineFolderless.events.some((e) => /bootout|bootstrap/.test(e)) && mineFolderless.state() === 'running') {
      pass('this checkout\'s plist, and launchd does not give the loaded job\'s folder: deferred with the job left running, since the plist is not what was loaded');
    } else fail(`own plist, loaded job's folder unknown: ${JSON.stringify({ result: mineFolderless.result, events: mineFolderless.events })}`);
    if (leftAlone) {
      pass('a dashboard service that runs another checkout\'s web/: neither stopped nor started by this update');
    } else fail(`other checkout's service in a run: ${JSON.stringify({ result, events, logged })}`);
    if (failedOk && folderlessOk && ![...failed.events, ...folderless.events].some((e) => /bootout|bootstrap/.test(e))) {
      pass('another checkout\'s plist, and launchd does not answer or does not give the loaded job\'s folder: deferred, since the loaded job may be this checkout\'s');
    } else fail(`other checkout's plist, loaded job unknown: ${JSON.stringify({ failed: failed.result, folderless: folderless.result })}`);
  }
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
