#!/usr/bin/env node
/**
 * updater-web-update-recovery.test.mjs — the opt-in web/ update when things go
 * wrong or run somewhere unusual (#3269): a failed build rolls web/ back whole;
 * a scheduled scan in a separate data root defers it; an update killed mid-build
 * leaves a journal, check reports it, apply and rollback refuse, recover-web
 * restores the previous web/ and the same command then completes; the flag
 * survives the linked-worktree redirect; a non-default branch defers web/ with
 * the core commit; and an updater from before the flag says it was dropped.
 *
 * The fixture (tests/helpers/web-update-fixture.mjs) is a disposable copy of
 * this tree with a local bare upstream and stand-ins for curl, npm and the
 * service managers; real git and a real filesystem throughout.
 */
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import { pass, fail, warn } from './helpers.mjs';
import { ROOT, fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

const fb = fixtureBase('co-web-recovery-');
const { base, git, sha256, read, tail } = fb;

console.log('\n🧪 web/ update: failures, interruption and recovery, redirects and older updaters');

try {
  const fx = createUpstreamFixture(fb);
  const {
    inst, v1, installedSha, installedWeb, releaseWeb, mainWeb, svcState,
    cli, calls, npmCalls, serviceCalls, isStop, isStart, head, webAt, diskIs, subjects, journalDir, journalExists, runDirs,
    installService, serviceSupported, userHashes, reset, releaseCommitted, webFile,
  } = fx;
  const webLib = await import(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href);
  reset();

  // A failed build: the previous web/ comes back whole, and the service runs
  // again on it. (A failed install, and the other service cases, are driven
  // directly in section 3: they need no updater around them.)
  {
    reset();
    if (serviceSupported) installService(true);
    const before = head();
    const r = cli(['apply', '--include-web', '--confirm'], { CO_TEST_NPM_FAIL: 'build' });
    const own = subjects(`${before}..HEAD`);
    if (r.status === 4 && own.length === 1 && releaseCommitted(before) && webAt() === installedWeb && diskIs(installedWeb)
      && read(join(inst, 'web', 'node_modules', '.installed')) === '0.1.0' && read(join(inst, 'web', '.next', 'BUILD_ID')) === '0.1.0'
      && read(join(inst, 'web', '.env.local')) === 'CAREER_OPS_FIXTURE_SECRET=keep-me\n' && read(join(inst, 'web', 'notes.md')) === 'my own notes\n'
      && /failed and was undone/.test(r.stderr) && !journalExists() && runDirs().length === 0) {
      pass('npm run build fails: web/ commit undone, previous tree back with its own node_modules and build, exit 4');
    } else fail(`failed build ${tail(r)} ${JSON.stringify(own)}`);
    if (serviceSupported) {
      if (read(svcState) === 'running') pass('after the failed build, the dashboard service runs again on the previous tree');
      else fail(`service after failed build: ${read(svcState)}`);
    }
  }

  // A separate data root, where a scheduled scan holds the runner lock.
  {
    reset();
    const dataRoot = join(base, 'data-root');
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    const { tryAcquireDirLockSync, releaseOrWarn } = await import(pathToFileURL(join(ROOT, 'lib', 'dir-lock.mjs')).href);
    const lockDir = webLib.scheduledRunnerLockDir({ dataRoot, env: {} });
    const lock = tryAcquireDirLockSync(lockDir, { staleMs: 60_000, owner: { holder: 'fixture scan' } });
    const before = head();
    const r = cli(['apply', '--include-web', '--confirm'], { CAREER_OPS_DATA_DIR: dataRoot });
    const stillHeld = existsSync(lockDir) && (read(join(lockDir, 'owner.json')) || '').includes('fixture scan');
    if (lock) releaseOrWarn(lock);
    if (r.status === 4 && releaseCommitted(before) && webAt() === installedWeb && diskIs(installedWeb) && /scheduled scan is running/.test(r.stderr) && stillHeld) {
      pass('separate data root: a scheduled scan holding the runner lock there defers web/ (core updated); its lock is not taken over');
    } else fail(`scheduled scan running ${tail(r)}`);
  }

  // Interrupted mid-build, then recovered.
  {
    reset();
    if (serviceSupported) installService(true);
    const before = head();
    const r = cli(['apply', '--include-web', '--confirm'], { CO_TEST_NPM_KILL: 'build' });
    const afterKill = head();
    // The parent sees the child die after the core commit: it reports the core
    // as applied (exit 4) and restores none of its pre-update copies over it.
    if (r.status === 4 && journalExists() && /core update was applied, but the web\/ update was interrupted/.test(r.stderr) && /recover-web/.test(r.stderr)
      && !/self-reexec failed/.test(r.stderr) && releaseCommitted(before)) {
      pass('an update killed mid-build: exit 4, core kept, journal left, recover-web named');
    }
    else fail(`killed update ${tail(r)}`);
    const c = cli(['check']);
    let json = null;
    try { json = JSON.parse(c.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
    if (json && /interrupted web\/ update/.test(c.stderr) && /recover-web/.test(c.stderr)) pass('check still prints one JSON line, and the interrupted update on stderr');
    else fail(`check with a pending journal ${tail(c)}`);
    const again = cli(['apply', '--confirm']);
    const rb = cli(['rollback']);
    if (again.status !== 0 && /interrupted web\/ update/.test(again.stderr) && rb.status !== 0 && /interrupted web\/ update/.test(rb.stderr) && head() === afterKill) {
      pass('apply and rollback refuse to start while an interrupted web/ update is pending, and change nothing');
    } else fail(`refusal with a journal: apply ${tail(again)} rollback ${tail(rb)}`);
    const rec = cli(['recover-web']);
    const coreSubjects = subjects(`${installedSha}..HEAD`);
    if (rec.status === 0 && webAt() === installedWeb && diskIs(installedWeb) && coreSubjects.length === 1 && releaseCommitted(installedSha)
      && read(join(inst, 'web', 'node_modules', '.installed')) === '0.1.0' && read(join(inst, 'web', '.env.local')) === 'CAREER_OPS_FIXTURE_SECRET=keep-me\n'
      && !journalExists() && runDirs().length === 0) {
      pass('recover-web restores the previous web/ (with its install and build) and undoes the web/ commit; the core update stays');
    } else fail(`recover-web ${tail(rec)} ${JSON.stringify(coreSubjects)}`);
    if (serviceSupported) {
      if (read(svcState) === 'running') pass('recover-web starts the dashboard service the interrupted update had stopped');
      else fail(`service after recover-web: ${read(svcState)}`);
    }
    const retry = cli(['apply', '--include-web', '--confirm']);
    if (retry.status === 0 && webAt() === releaseWeb && diskIs(releaseWeb)) pass('after recovery, the same command completes the update');
    else fail(`retry after recovery ${tail(retry)}`);
  }

  // The flag survives the redirect from a linked worktree to the main checkout.
  {
    reset();
    const wt = join(base, 'wt');
    git(inst, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
    const r = cli(['apply', '--include-web', '--confirm'], {}, wt);
    if (r.status === 0 && webAt() === releaseWeb && git(wt, 'rev-parse', 'HEAD') === installedSha) {
      pass('from a linked worktree, --include-web reaches the main checkout\'s updater and the worktree is untouched');
    } else fail(`worktree redirect ${tail(r)}`);
    git(inst, 'worktree', 'remove', '--force', wt);
    git(inst, 'branch', '-D', 'feature');
  }

  // Not on the default branch: the core is staged, not committed, so web/ waits.
  {
    reset();
    git(inst, 'checkout', '-q', '-b', 'topic');
    const r = cli(['apply', '--include-web', '--confirm']);
    if (r.status === 4 && webAt() === installedWeb && diskIs(installedWeb) && /--commit-on-branch/.test(r.stderr)) {
      pass('on a non-default branch the web/ update is deferred with the core commit, and says how to proceed');
    } else fail(`non-default branch ${tail(r)}`);
    git(inst, 'reset', '-q', '--hard');
    git(inst, 'checkout', '-q', 'main');
    git(inst, 'branch', '-D', 'topic');
  }

  // Self-refresh from an updater that predates the flag: it does not forward
  // it, and the new updater says so instead of silently ignoring it.
  // The previous updater is the parent of the commit that added the flag; a
  // shallow clone without that history skips this check and says so.
  // The oldest such commit: later ones also change how often the name occurs,
  // and their parents already have the flag.
  let legacyCommit = '';
  try {
    const introduced = git(ROOT, 'log', '--format=%H', '-S', 'INCLUDE_WEB_FLAG', '--', 'update-system.mjs').split('\n').filter(Boolean).pop() || '';
    legacyCommit = introduced ? git(ROOT, 'rev-parse', '--verify', '--quiet', `${introduced}^`) : git(ROOT, 'rev-parse', 'HEAD');
    execFileSync('git', ['cat-file', '-e', `${legacyCommit}:update-system.mjs`], { cwd: ROOT, stdio: 'ignore' });
    if (execFileSync('git', ['show', `${legacyCommit}:update-system.mjs`], { cwd: ROOT, maxBuffer: 64 << 20 }).toString().includes('INCLUDE_WEB_FLAG')) legacyCommit = '';
  } catch {
    legacyCommit = '';
  }
  if (!legacyCommit) {
    warn('legacy-parent check skipped: no commit with the updater from before --include-web in this clone');
  } else {
    reset();
    for (const f of ['update-system.mjs', 'lib/update-manifest.mjs']) {
      writeFileSync(join(inst, f), execFileSync('git', ['show', `${legacyCommit}:${f}`], { cwd: ROOT, maxBuffer: 64 << 20 }));
    }
    rmSync(join(inst, 'lib', 'update-web.mjs'), { force: true });
    git(inst, 'add', '-A', '--', 'update-system.mjs', 'lib/update-manifest.mjs', 'lib/update-web.mjs');
    git(inst, 'commit', '-q', '-m', 'install with the previous updater');
    const r = cli(['apply', '--include-web', '--confirm']);
    if (r.status === 0 && webAt() === installedWeb && /predates --include-web/.test(r.stdout)) {
      pass('an older installed updater drops the flag; the new one leaves web/ and says the flag did not reach it');
    } else fail(`legacy parent ${tail(r)}`);
    const second = cli(['apply', '--include-web', '--confirm']);
    if (second.status === 0 && webAt() === releaseWeb && diskIs(releaseWeb)) pass('the next run, from the refreshed updater, updates web/');
    else fail(`second pass after legacy parent ${tail(second)}`);

    // The other way round: this updater installing a release whose own updater
    // predates the flag. The child it hands over to ignores --include-web and
    // says nothing about web/, so the parent reports it: exit 4, not 0.
    // Last in this file: it publishes a release the fixture's upstream keeps.
    reset();
    const { work } = fx;
    const [major, minor] = v1.split('.');
    const v2 = `${major}.${Number(minor) + 1}.0`;
    git(work, 'reset', '-q', '--hard', `career-ops-v${v1}`);
    for (const f of ['update-system.mjs', 'lib/update-manifest.mjs']) {
      writeFileSync(join(work, f), execFileSync('git', ['show', `${legacyCommit}:${f}`], { cwd: ROOT, maxBuffer: 64 << 20 }));
    }
    rmSync(join(work, 'lib', 'update-web.mjs'), { force: true });
    writeFileSync(join(work, 'VERSION'), `${v2}\n`);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', `release ${v2}, with the previous updater`);
    git(work, 'tag', '-a', `career-ops-v${v2}`, '-m', v2);
    git(work, 'push', '-q', 'origin', `career-ops-v${v2}`);
    writeFileSync(join(base, 'latest-tag'), `career-ops-v${v2}`);
    const older = cli(['apply', '--include-web', '--confirm']);
    if (older.status === 4 && read(join(inst, 'VERSION')).trim() === v2 && webAt() === installedWeb && diskIs(installedWeb)
      && /target updater predates --include-web/.test(older.stdout) && /web\/ was not updated: the target's updater predates --include-web/.test(older.stderr)) {
      pass('a target whose updater predates the flag: the core is updated, web/ is left as it is, and the run exits 4 saying so');
    } else fail(`target updater from before the flag ${tail(older)}`);
  }
} catch (err) {
  fail(`web/ update e2e crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
