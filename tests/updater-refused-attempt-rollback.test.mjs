#!/usr/bin/env node
/**
 * updater-refused-attempt-rollback.test.mjs — an update that installed nothing
 * is not a rollback point (#3269). Rollback restores the newest backup paired
 * with a target, so a refused attempt that had paired its own, taken after an
 * --include-web update, hid the backup that undoes that update. Through the
 * CLI, on the fixture the other web/ update end-to-end tests use.
 */
import { execFileSync } from 'child_process';
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'fs';
import { delimiter, join } from 'path';
import { fail, pass, rmSync, sealProcessGitEnv } from './helpers.mjs';
import { fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

sealProcessGitEnv();

console.log('\n🧪 web/ update: a later attempt that installs nothing does not hide its rollback point');

const fb = fixtureBase('co-web-refused-attempt-');
const { base, git, tail } = fb;
try {
  const fx = createUpstreamFixture(fb);
  const { inst, work, installedSha, installedWeb, cli, head, webAt, diskIs, reset } = fx;

  // An update to another target that installs nothing does not hide the web/
  // update before it: not one refused before a file is written, nor one that
  // fails later and puts everything back. One that leaves something changed
  // stays a rollback point, since rollback is what undoes that.
  {
    reset();
    appendFileSync(join(work, 'update-system.mjs'), '// fixture: the next target\n');
    writeFileSync(join(work, 'fixture-shipped.txt'), 'the target\'s\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'the next target');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    const next = git(work, 'rev-parse', 'HEAD');
    const first = cli(['apply', '--include-web', '--confirm']);
    const afterFirst = head();
    // An untracked file of the user's at a path the next target ships.
    const own = join(inst, 'fixture-shipped.txt');
    writeFileSync(own, 'mine\n');
    const backupsNow = () => git(inst, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*').split('\n').filter(Boolean).sort();
    const pairedNow = () => git(inst, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/backup-pre-update-target/').split('\n').filter(Boolean).sort();
    const [only] = backupsNow();
    const onlyFirstPaired = () => pairedNow().join() === only && head() === afterFirst && git(inst, 'status', '--porcelain', '--untracked-files=no') === '';
    // A backup is named to the second: an attempt that starts in the same second
    // as the one before it (a refusal is that fast) could not create its own.
    const nextSecond = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    const toNext = ['apply', '--channel', 'main', '--confirm'];
    const refused = cli([...toNext, '--expect-sha', installedSha]);
    const afterRefused = refused.status === 1 && /target moved since the preview/.test(refused.stderr) && backupsNow().length === 2 && onlyFirstPaired();
    let putBack = true;
    let leftChanged = true;
    let failed = refused;
    let broken = refused;
    if (process.platform !== 'win32') {
      // git fails the child's checkout of the target, after the parent wrote
      // the new updater; the second time the user's untracked file
      // is left with the target's contents, under the same name.
      const shimDir = join(base, 'git-shim-checkout');
      mkdirSync(shimDir, { recursive: true });
      const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim();
      const shim = (extra) => {
        writeFileSync(join(shimDir, 'git'), [
          '#!/bin/sh',
          'if [ -n "$CAREER_OPS_UPDATE_REEXEC_TOKEN" ]; then',
          `  case "$*" in *"checkout ${next} "*) ${extra} echo "fatal: fixture checkout failure" >&2; exit 128 ;; esac`,
          'fi',
          `exec "${realGit}" "$@"`,
          '',
        ].join('\n'));
        chmodSync(join(shimDir, 'git'), 0o755);
      };
      const PATH = `${shimDir}${delimiter}${process.env.PATH}`;
      shim('');
      nextSecond();
      failed = cli(toNext, { PATH });
      putBack = failed.status === 1 && /fixture checkout failure/.test(failed.stderr) && /This attempt changed nothing/.test(failed.stderr) && backupsNow().length === 3 && onlyFirstPaired();
      shim('echo "the target\'s" > fixture-shipped.txt;');
      nextSecond();
      broken = cli(toNext, { PATH });
      leftChanged = broken.status === 1 && !/This attempt changed nothing/.test(broken.stderr) && backupsNow().length === 4 && pairedNow().join() === [only, backupsNow()[3]].join();
      git(inst, 'update-ref', '-d', `refs/backup-pre-update-target/${backupsNow()[3]}`);
    }
    rmSync(own, { force: true });
    const r = cli(['rollback', '--include-web', '--confirm']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 0 && afterRefused && putBack && leftChanged && r.status === 0 && picked === only && webAt() === installedWeb && diskIs(installedWeb)) {
      pass('an update to another target that is refused, or fails and puts everything back, is not a rollback point: rollback still undoes the web/ update before it; one that leaves something changed, if only an untracked file\'s contents, is');
    } else {
      fail(`attempts that installed nothing: first ${first.status}, refused ok ${afterRefused}, put back ok ${putBack}, left changed ok ${leftChanged}, backups ${JSON.stringify(backupsNow())}, paired ${JSON.stringify(pairedNow())}, picked ${picked} ${tail(refused)} ${tail(failed)} ${tail(broken)} ${tail(r)}`);
    }
  }
} catch (err) {
  fail(`web/ update e2e crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
