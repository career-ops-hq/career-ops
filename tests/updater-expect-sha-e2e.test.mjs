#!/usr/bin/env node
/**
 * End-to-end check of `update-system.mjs apply --expect-sha`.
 *
 * The upstream is a local bare repository. Git's url.<base>.insteadOf rewrites
 * the canonical GitHub URL to it for the child process only, and a `curl` that
 * always fails sits first on PATH so the GitHub ref API is never reached. No
 * live remote, no real checkout and no user file is touched: the installation
 * under test is a throwaway copy of this tree.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync, existsSync, chmodSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { spawnSync, execFileSync } from 'child_process';
import { pass, fail } from './helpers.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CANON = 'https://github.com/career-ops-hq/career-ops.git';
const base = mkdtempSync(join(tmpdir(), 'co-expect-sha-'));
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(base, 'no-global-config'),
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

console.log('\n🧪 Testing apply --expect-sha against a local moving remote...');

try {
  // Installation: this tree's tracked files, committed as the base.
  const inst = join(base, 'inst');
  mkdirSync(inst);
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 << 20 }).toString().split('\0').filter(Boolean);
  for (const f of tracked) {
    const src = join(ROOT, f);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(join(inst, f)), { recursive: true });
    cpSync(src, join(inst, f));
  }
  git(inst, 'init', '-q', '-b', 'main');
  git(inst, 'add', '-A');
  git(inst, 'commit', '-q', '-m', 'installed');
  const installedSha = git(inst, 'rev-parse', 'HEAD');
  const installedVersion = readFileSync(join(inst, 'VERSION'), 'utf-8').trim().split(/\s+/)[0];
  const [maj, min] = installedVersion.split('.');

  // Upstream: bare repo that starts at the installed commit.
  const bare = join(base, 'upstream.git');
  git(base, 'clone', '-q', '--bare', inst, bare);
  const work = join(base, 'work');
  git(base, 'clone', '-q', bare, work);
  const tagFile = join(base, 'latest-tag');
  const release = (n) => {
    const v = `${maj}.${Number(min) + n}.0`;
    writeFileSync(join(work, 'VERSION'), `${v}\n`);
    writeFileSync(join(work, 'modes', 'update.md'), readFileSync(join(work, 'modes', 'update.md'), 'utf-8') + `\n<!-- fixture release ${v} -->\n`);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', `release ${v}`);
    git(work, 'tag', '-a', `career-ops-v${v}`, '-m', v);
    git(work, 'push', '-q', 'origin', 'main', '--tags');
    writeFileSync(tagFile, `career-ops-v${v}`);
    return { v, sha: git(work, 'rev-parse', 'HEAD'), tag: `career-ops-v${v}` };
  };
  const first = release(1);
  // apply cuts a backup branch before it pins; clear them between runs.
  const reset = (dir) => {
    git(dir, 'reset', '-q', '--hard', installedSha);
    for (const b of git(dir, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n').filter(Boolean)) git(dir, 'branch', '-D', b);
    for (const r of git(dir, 'for-each-ref', '--format=%(refname)', 'refs/career-ops').split('\n').filter(Boolean)) git(dir, 'update-ref', '-d', r);
    rmSync(join(dir, '.update-lock'), { force: true });
  };

  // A curl that answers only the "latest release" question, from a local file,
  // and fails everything else, so the GitHub API is never reached.
  const bin = join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *releases/latest*) printf '{"tag_name":"%s"}' "$(cat '${tagFile}')";; *) exit 22;; esac\n`);
  chmodSync(join(bin, 'curl'), 0o755);

  // A matching apply ends in refreshDependencies(): a real `npm install` and
  // `npx playwright install chromium`. Shadow both with stubs that succeed, so
  // this test never installs packages or downloads Chromium. A Chromium left in
  // the shared cache makes the browser suites that skip when it is missing run
  // instead, on machines that lack their fonts.
  for (const tool of ['npm', 'npx']) {
    writeFileSync(join(bin, tool), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, tool), 0o755);
  }

  const env = {
    ...gitEnv,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_1: `url.${bare}.insteadOf`,
    GIT_CONFIG_VALUE_1: CANON,
  };
  const apply = (cwd, ...flags) => spawnSync(process.execPath, ['update-system.mjs', 'apply', '--confirm', ...flags], { cwd, env, encoding: 'utf-8', timeout: 90000 });
  const state = (dir) => `${git(dir, 'rev-parse', 'HEAD')}|${readFileSync(join(dir, 'VERSION'), 'utf-8').trim()}|${git(dir, 'status', '--porcelain')}`;
  const before = state(inst);
  const refused = (r) => r.status !== 0 && /target moved since the preview|--expect-sha needs a full commit SHA/.test(r.stderr + r.stdout);

  // The upstream moves after the preview (first.sha was what was previewed).
  const second = release(2);

  for (const [label, flag] of [
    ['a SHA the remote no longer serves (moved after the preview)', first.sha],
    ['a short SHA', first.sha.slice(0, 12)],
    ['an empty value', ''],
  ]) {
    const r = apply(inst, '--channel', 'main', `--expect-sha=${flag}`);
    if (refused(r) && state(inst) === before) pass(`main channel: ${label} is refused and no tracked file changed`);
    else fail(`main channel: ${label} not refused cleanly (status ${r.status}) ${(r.stderr + r.stdout).slice(-300)}`);
    reset(inst);
  }
  {
    const r = apply(inst, '--channel', 'main', '--expect-sha');
    if (refused(r) && state(inst) === before) pass('main channel: --expect-sha with no value is refused and no tracked file changed');
    else fail(`main channel: valueless --expect-sha not refused cleanly ${(r.stderr + r.stdout).slice(-300)}`);
    reset(inst);
  }
  {
    const r = apply(inst, '--channel', 'release', `--expect-sha=${first.sha}`);
    if (refused(r) && state(inst) === before) pass('release channel: the previous release commit is refused after a newer tag appeared');
    else fail(`release channel: stale SHA not refused cleanly ${(r.stderr + r.stdout).slice(-300)}`);
    reset(inst);
  }

  // Redirect: from a linked worktree on another branch, the flag must reach the
  // updater in the checkout that has main (inst), and the caller stays untouched.
  const wt = join(base, 'wt');
  git(inst, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
  const wtBefore = state(wt);
  const instVersion = () => readFileSync(join(inst, 'VERSION'), 'utf-8').trim();
  {
    const r = apply(wt, '--channel', 'main', `--expect-sha=${first.sha}`);
    if (refused(r) && state(wt) === wtBefore && state(inst) === before && !/Update complete/.test(r.stdout)) pass('worktree redirect: a mismatch is refused by the target checkout and nothing changes');
    else fail(`worktree redirect: mismatch not refused ${(r.stderr + r.stdout).slice(-300)}`);
    reset(inst);
  }
  {
    const r = apply(wt, '--channel', 'main', `--expect-sha=${second.sha}`);
    if (r.status === 0 && instVersion() === second.v && state(wt) === wtBefore) pass('worktree redirect: a matching SHA installs into the main checkout and leaves the worktree alone');
    else fail(`worktree redirect: matching install failed (status ${r.status}, main VERSION ${instVersion()}) ${(r.stderr + r.stdout).slice(-400)}`);
  }
  git(inst, 'worktree', 'remove', '--force', wt);
  reset(inst);

  // Matching install in place, main channel then release channel.
  {
    const r = apply(inst, '--channel', 'main', `--expect-sha=${second.sha}`);
    const v = readFileSync(join(inst, 'VERSION'), 'utf-8').trim();
    if (r.status === 0 && v === second.v) pass('main channel: a matching SHA installs the previewed commit');
    else fail(`main channel: matching install failed (status ${r.status}, VERSION ${v}) ${(r.stderr + r.stdout).slice(-400)}`);
  }
  reset(inst);
  {
    const r = apply(inst, '--channel', 'release', `--expect-sha=${second.sha}`);
    const v = readFileSync(join(inst, 'VERSION'), 'utf-8').trim();
    if (r.status === 0 && v === second.v) pass('release channel: the annotated tag resolves to the commit and a matching SHA installs');
    else fail(`release channel: matching install failed (status ${r.status}, VERSION ${v}) ${(r.stderr + r.stdout).slice(-400)}`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
