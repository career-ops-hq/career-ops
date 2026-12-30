#!/usr/bin/env node
/**
 * updater-retry-link-lookup.test.mjs — a second run of `apply --include-web`
 * whose first run left no record of its commit, or that git cannot look up
 * (#3269). Through the CLI, on the fixture the other web/ update end-to-end
 * tests use; tests/updater-retry-link-web-commit.test.mjs checks
 * linkRetryBackup itself.
 */
import { execFileSync } from 'child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'fs';
import { delimiter, join } from 'path';
import { fail, pass, rmSync, sealProcessGitEnv } from './helpers.mjs';
import { fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

sealProcessGitEnv();

console.log('\n🧪 web/ update: a retry whose first run is unrecorded, or cannot be looked up');

const fb = fixtureBase('co-web-retry-lookup-');
const { base, git, tail } = fb;
try {
  const fx = createUpstreamFixture(fb);
  const { inst, installedSha, installedWeb, cli, head, webAt, diskIs, reset } = fx;

  // Git fails once, while the retry looks for the run it continues. The retry
  // stops before its backup is paired, so rollback, with git working again,
  // still goes back to before the first run.
  if (process.platform !== 'win32') {
    reset();
    const first = cli(['apply', '--include-web', '--confirm']);
    const afterFirst = head();
    const shimDir = join(base, 'git-shim');
    mkdirSync(shimDir, { recursive: true });
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim();
    writeFileSync(join(shimDir, 'git'), [
      '#!/bin/sh',
      'if [ "$*" = "for-each-ref --format=%(refname:short) refs/heads/backup-pre-update-*" ]; then',
      '  echo "fatal: cannot list refs" >&2; exit 128',
      'fi',
      `exec "${realGit}" "$@"`,
      '',
    ].join('\n'));
    chmodSync(join(shimDir, 'git'), 0o755);
    const second = cli(['apply', '--include-web', '--confirm'], { PATH: `${shimDir}${delimiter}${process.env.PATH}` });
    const untouched = head() === afterFirst && git(inst, 'status', '--porcelain', '--untracked-files=no') === '';
    const backups = git(inst, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*').split('\n').filter(Boolean).sort();
    const pairedRefs = git(inst, 'for-each-ref', '--format=%(refname)', 'refs/backup-pre-update-target/');
    const r = cli(['rollback', '--include-web', '--confirm']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 0 && second.status === 1 && /could not tell whether this run continues an earlier update/.test(second.stderr)
      && /No system files were changed/.test(second.stderr) && untouched && backups.length === 2
      && pairedRefs === `refs/backup-pre-update-target/${backups[0]}` && r.status === 0 && picked === backups[0] && webAt() === installedWeb) {
      pass('a retry that could not tell whether it continues an earlier run: it stops with nothing changed and its backup not paired, and rollback goes back to before the first run');
    } else {
      fail(`retry with a failed lookup: first ${first.status}, second ${second.status}, backups ${JSON.stringify(backups)}, paired ${pairedRefs}, picked ${picked} ${tail(second)} ${tail(r)}`);
    }
  }

  // A first run whose installed commit could not be recorded at all (a ref
  // sits where those refs' directory would be). The same command run again
  // still finds that run's commits on the commit its backup holds, and is
  // linked to it. The same with a commit-message hook that rewrites the core
  // commit's subject (the web/ one's is left: whether web/ has local changes is
  // told by it, so rollback would keep web/ as it is).
  for (const hook of [false, true]) {
    reset();
    const hookFile = join(inst, '.git', 'hooks', 'commit-msg');
    if (hook) {
      mkdirSync(join(inst, '.git', 'hooks'), { recursive: true });
      writeFileSync(hookFile, '#!/bin/sh\ncase "$(head -n 1 "$1")" in *web/*) exit 0 ;; esac\n{ echo "PROJ-7 system update"; tail -n +2 "$1"; } > "$1.new" && mv "$1.new" "$1"\n');
      chmodSync(hookFile, 0o755);
    }
    // Refs the cases above left under that name would be in the way of the blocker.
    for (const ref of git(inst, 'for-each-ref', '--format=%(refname)', 'refs/backup-pre-update-installed/').split('\n').filter(Boolean)) {
      git(inst, 'update-ref', '-d', ref);
    }
    git(inst, 'update-ref', 'refs/backup-pre-update-installed', 'HEAD');
    const first = cli(['apply', '--include-web', '--confirm']);
    const afterFirst = head();
    const coreSubject = git(inst, 'log', '-1', '--format=%s', `${afterFirst}^`);
    const second = cli(['apply', '--include-web', '--confirm']);
    const backups = git(inst, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*').split('\n').filter(Boolean).sort();
    const recorded = git(inst, 'for-each-ref', '--format=%(refname)', 'refs/backup-pre-update-installed/');
    const r = cli(['rollback', '--include-web', '--confirm']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 0 && (coreSubject === 'PROJ-7 system update') === hook && /could not record the commit this update made/.test(first.stderr) && recorded === '' && afterFirst !== installedSha
      && second.status === 0 && /continues the update backed up in/.test(second.stdout) && backups.length === 2
      && r.status === 0 && picked === backups[0] && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha && webAt() === installedWeb && diskIs(installedWeb)) {
      pass(`a first run that could not record its commits${hook ? ', the core one\'s subject rewritten by a hook' : ''}: the retry is still linked to its backup, and rollback goes back to before the first run`);
    } else {
      fail(`retry after an unrecorded first run (${hook ? 'hook' : 'no hook'}, core subject ${coreSubject}): first ${first.status}, second ${second.status}, recorded ${recorded}, backups ${JSON.stringify(backups)}, picked ${picked} ${tail(first)} ${tail(second)} ${tail(r)}`);
    }
    rmSync(hookFile, { force: true });
    try { git(inst, 'update-ref', '-d', 'refs/backup-pre-update-installed'); } catch { /* the fixture is removed below */ }
  }
} catch (err) {
  fail(`web/ update e2e crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
