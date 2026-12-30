#!/usr/bin/env node
/**
 * End-to-end check of `update-system.mjs apply --expect-sha` and `--expect-ref`.
 *
 * The upstream is a local bare repository. Git's url.<base>.insteadOf rewrites
 * the canonical GitHub URL to it for the child process only, and a preload
 * answers the updater's `curl` and package-install calls from inside the updater
 * process, so the GitHub API is never reached on any platform. No live remote, no real checkout and no user file is touched: the installation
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
// No background maintenance: the commit that sets the installation up makes git
// repack it, and a clone of it that runs meanwhile can fail. In the config file,
// since some runs below set GIT_CONFIG_COUNT pairs of their own.
const gitConfig = join(base, 'gitconfig');
writeFileSync(gitConfig, '[maintenance]\n\tauto = false\n');
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
  // Committing this whole tree leaves enough loose objects for git to start its
  // maintenance in the background, which packs and deletes them while the clone
  // below copies them: "failed to copy file ... No such file or directory".
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false',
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

  // The updater runs as a child `node`, so the two external programs it would
  // otherwise reach are answered from inside that process, the same way on every
  // platform. A preload (NODE_OPTIONS, so the self-bootstrap re-exec inherits it)
  // replaces child_process.execFile for `curl` and child_process.execSync for the
  // dependency refresh. update-system.mjs binds both names at import time, after
  // the preload has run. A PATH shim cannot do this: it must be a shell script on
  // POSIX, and on Windows execFile('curl') never looks past a real curl.exe, which
  // then asks the live GitHub API. Anything else passes through untouched.
  // Every intercepted call is appended to `mockLog` so the test can check the
  // preload was what answered.
  const mockLog = join(base, 'mock-calls.log');
  const preload = join(base, 'mock-child-process.cjs');
  writeFileSync(preload, `
const cp = require('child_process');
const fs = require('fs');
const log = (line) => fs.appendFileSync(process.env.CO_TEST_MOCK_LOG, line + '\\n');
const realExecFile = cp.execFile;
const realExecSync = cp.execSync;
cp.execFile = function (file, args, opts, cb) {
  if (file !== 'curl') return realExecFile.apply(this, arguments);
  const done = typeof opts === 'function' ? opts : cb;
  const url = String((args || []).slice(-1)[0]);
  log('curl ' + url);
  if (url.includes('releases/latest')) {
    const tag = fs.readFileSync(process.env.CO_TEST_TAG_FILE, 'utf-8').trim();
    setImmediate(() => done(null, JSON.stringify({ tag_name: tag }), ''));
  } else {
    const err = Object.assign(new Error('curl failed'), { code: 22 });
    setImmediate(() => done(err, '', ''));
  }
  return { kill() {}, on() {} };
};
cp.execSync = function (command) {
  if (/^(npm install|npx playwright install)\\b/.test(String(command))) { log('exec ' + command); return Buffer.alloc(0); }
  return realExecSync.apply(this, arguments);
};
`);

  const env = {
    ...gitEnv,
    CO_TEST_MOCK_LOG: mockLog,
    CO_TEST_TAG_FILE: tagFile,
    // NODE_OPTIONS splits on spaces unless a value is double-quoted, and a temp
    // dir under a user name with a space is common on Windows.
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(preload.replace(/\\/g, '/'))}`.trim(),
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_2: `url.${bare}.insteadOf`,
    GIT_CONFIG_VALUE_2: CANON,
  };

  const apply = (cwd, ...flags) => spawnSync(process.execPath, ['update-system.mjs', 'apply', '--confirm', ...flags], { cwd, env, encoding: 'utf-8', timeout: 90000 });
  const state = (dir) => `${git(dir, 'rev-parse', 'HEAD')}|${readFileSync(join(dir, 'VERSION'), 'utf-8').trim()}|${git(dir, 'status', '--porcelain')}`;
  const before = state(inst);
  const refused = (r) => r.status !== 0 && /target moved since the preview|--expect-sha needs a full commit SHA/.test(r.stderr + r.stdout);

  // The upstream moves after the preview (first.sha was what was previewed).
  const second = release(2);

  {
    const r = apply(inst, '--channel', 'release', '--expect-ref', first.tag);
    const backups = git(inst, 'branch', '--list', 'backup-pre-update-*');
    if (r.status === 1 && /target changed/i.test(r.stderr) && state(inst) === before
      && !backups && !existsSync(join(inst, '.update-lock'))) {
      pass('release channel: a new release after the offer stops before backup or installation');
    } else fail(`release channel: stale offer not refused cleanly (status ${r.status}) ${(r.stderr + r.stdout).slice(-300)}`);
    reset(inst);
  }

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
    const r = apply(inst, '--channel', 'release', `--expect-ref=${second.tag}`, `--expect-sha=${second.sha}`);
    const v = readFileSync(join(inst, 'VERSION'), 'utf-8').trim();
    if (r.status === 0 && v === second.v) pass('release channel: the annotated tag resolves to the commit and a matching SHA installs');
    else fail(`release channel: matching install failed (status ${r.status}, VERSION ${v}) ${(r.stderr + r.stdout).slice(-400)}`);
  }
  // Backup retention after a finished update. A stale ref lock makes one old
  // backup impossible to delete, on every platform.
  reset(inst);
  {
    const old = [1, 2, 3, 4].map((n) => `backup-pre-update-1.0.0-2020010${n}T000000Z`);
    const manual = 'backup-pre-update-keep-me';
    for (const b of [...old, manual]) git(inst, 'branch', b, installedSha);
    const backups = () => git(inst, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n');
    const lock = join(inst, '.git', 'refs', 'heads', `${old[1]}.lock`);
    writeFileSync(lock, '');
    const blocked = apply(inst, '--channel', 'main', `--expect-sha=${second.sha}`);
    if (blocked.status === 0 && instVersion() === second.v && /Update complete/.test(blocked.stdout)
      && /could not remove old backup branches/.test(blocked.stderr) && old.every((b) => backups().includes(b))) {
      pass('a failed backup cleanup warns and the finished update still exits 0');
    } else fail(`failed backup cleanup changed the update result (status ${blocked.status}) ${(blocked.stderr + blocked.stdout).slice(-400)}`);
    rmSync(lock);
    // Stamps have one-second precision: move this backup back so the retry cannot need its name.
    const first = backups().find((b) => b !== manual && !old.includes(b));
    const moved = first.replace(/\d{8}T\d{6}Z$/, '20200105T000000Z');
    for (const ref of git(inst, 'for-each-ref', '--format=%(refname)').split('\n').filter((r) => r.endsWith(`/${first}`))) {
      git(inst, 'update-ref', ref.replace(first, moved), ref);
      git(inst, 'update-ref', '-d', ref);
    }

    git(inst, 'reset', '-q', '--hard', installedSha);
    const cleaned = apply(inst, '--channel', 'main', `--expect-sha=${second.sha}`);
    const left = backups();
    const kept = left.filter((b) => b !== manual);
    if (cleaned.status === 0 && left.includes(manual) && kept.length === 3 && kept.includes(old[3]) && !kept.includes(old[2])) {
      pass('a finished update keeps the newest 3 backups and leaves a hand-named branch alone');
    } else fail(`backup cleanup kept the wrong branches (status ${cleaned.status}): ${left.join(', ')} ${cleaned.stderr.slice(-300)}`);

    const newest = kept.find((b) => b !== moved && !old.includes(b));
    const back = spawnSync(process.execPath, ['update-system.mjs', 'rollback'], { cwd: inst, env, encoding: 'utf-8', timeout: 90000 });
    if (back.status === 0 && back.stdout.includes(`Rolling back to: ${newest}`) && instVersion().split(/\s+/)[0] === installedVersion) {
      pass('rollback after the cleanup still restores the newest backup');
    } else fail(`rollback after the cleanup failed (status ${back.status}) ${(back.stderr + back.stdout).slice(-400)}`);
  }
  // The preload, not a real curl or npm, answered the updater: the release lookup
  // and the dependency refresh both went through it.
  {
    const calls = existsSync(mockLog) ? readFileSync(mockLog, 'utf-8') : '';
    if (/^curl .*releases\/latest$/m.test(calls) && /^exec npm install /m.test(calls)) pass('the updater\'s curl and npm calls were answered by the test preload');
    else fail(`the preload did not answer the updater's curl and npm calls: ${JSON.stringify(calls.slice(0, 300))}`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
