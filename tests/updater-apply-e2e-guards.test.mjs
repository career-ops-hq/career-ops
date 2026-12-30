#!/usr/bin/env node
/**
 * updater-apply-e2e-guards.test.mjs — apply()'s high-stakes guards, run, not read.
 *
 * update-system.mjs apply() is not exported, so updater-migration-tests.mjs
 * pinned these guards with regexes over its source. A regex matches an
 * inverted or misplaced branch as readily as the right one, and fails on a
 * harmless rewording. Each check here runs the real `apply`
 * against a local upstream instead and asserts what the user would see:
 *
 *   - a target older than the installed version is refused, nothing changes (#3052)
 *   - a target that does not descend from what GitHub reports for the ref is
 *     refused, nothing changes (#3052)
 *   - the completion banner names the version that was installed (#3052)
 *   - uncommitted work is saved to a WIP stash ref before the update (#915)
 *   - a target path that did not materialize makes apply exit 1 with
 *     "Update incomplete", not "Update complete" (#1998)
 *   - a kept local edit to a system file stays out of the update commit (#2337)
 *   - the .gitignore and overlay writes, which run before `npm install`, work in
 *     an install with no js-yaml
 *
 * Same harness as updater-expect-sha-e2e.test.mjs: the installation is a copy
 * of this tree, the upstream is a local bare repository reached through
 * url.<base>.insteadOf, and a preload answers curl and npm from inside the
 * updater process, so no network is used on any platform.
 */
import { execFileSync, spawnSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { pass, fail, sealProcessGitEnv } from './helpers.mjs';

// Before anything reads process.env: an inherited GIT_DIR or GIT_INDEX_FILE
// would point the fixture's git runs, and the updater's, at another repository.
sealProcessGitEnv();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CANON = 'https://github.com/career-ops-hq/career-ops.git';
const base = mkdtempSync(join(tmpdir(), 'co-apply-guards-'));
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
const tail = (r) => `${r.stdout}${r.stderr}`.slice(-400);

console.log('\n🧪 Testing apply guards end to end against a local upstream...');

try {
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
  git(inst, 'init', '-q', '-b', 'main');
  git(inst, 'add', '-A');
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
  const out = realExecFileSync.apply(this, arguments);
  const drop = process.env.CO_TEST_DROP_FILE;
  const specs = Array.isArray(args) && args.includes('checkout') ? args.slice(args.indexOf('--') + 1) : [];
  if (drop && file === 'git' && specs.some((s) => s === drop || drop.startsWith(s.endsWith('/') ? s : s + '/'))) {
    fs.rmSync(path.join(process.cwd(), drop), { force: true });
    log('dropped ' + drop);
  }
  return out;
};
cp.execSync = function (command) {
  if (/^(npm install|npx playwright install)\\b/.test(String(command))) { log('exec ' + command); return Buffer.alloc(0); }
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

  // ── #3052: a target older than the installed version is refused ──────────
  {
    // X.0.0 has no older minor: the previous major is older too.
    if (min === 0 && maj === 0) throw new Error(`installed VERSION ${installedVersion} has no older version to publish`);
    publish(min > 0 ? `${maj}.${min - 1}.0` : `${maj - 1}.99.0`);
    const r = apply(inst);
    if (r.status !== 0 && /is older than installed .*refusing/.test(r.stdout + r.stderr) && !/Update complete/.test(r.stdout) && state(inst) === before) {
      pass('a target older than the installed version is refused and no tracked file changed (#3052)');
    } else {
      fail(`an older target was not refused cleanly (status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
  }

  // ── #3052: a target that does not descend from the API's ref is refused ──
  {
    const target = publish(next);
    // A commit the fetch never sees: GitHub "reports" a main that the fetched
    // tree does not descend from.
    git(work, 'checkout', '-q', '--detach', installedSha);
    writeFileSync(join(work, 'e2e-unrelated.txt'), 'other\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'unrelated');
    const reported = git(work, 'rev-parse', 'HEAD');
    writeFileSync(refShaFile, `${reported}\n`);
    const r = apply(inst);
    rmSync(refShaFile, { force: true });
    if (r.status !== 0 && /does not descend from upstream main/.test(r.stdout + r.stderr) && state(inst) === before) {
      pass('a target that does not descend from the ref GitHub reports is refused and no tracked file changed (#3052)');
    } else {
      fail(`a target off the reported ref was not refused cleanly (status ${r.status}) ${tail(r)}`);
    }
    // The refused run cut a backup branch named to the second; clear it so the
    // next run cannot collide with it.
    reset(inst);
    // Non-vacuity: with the API reporting the fetched commit itself, the same
    // target installs.
    writeFileSync(refShaFile, `${target}\n`);
    const ok = apply(inst);
    rmSync(refShaFile, { force: true });
    if (ok.status === 0 && git(inst, 'rev-parse', `HEAD:${SYSTEM_FILE}`) === git(bare, 'rev-parse', `${target}:${SYSTEM_FILE}`)) {
      pass('the same target installs when the reported ref matches it');
    } else {
      fail(`the matching target did not install (status ${ok.status}) ${tail(ok)}`);
    }
    reset(inst);
  }

  // ── #3052 banner and #915 WIP stash, on one successful update ────────────
  {
    publish(next);
    writeFileSync(join(inst, USER_NOTE), 'uncommitted edit\n');
    const r = apply(inst);
    const out = r.stdout + r.stderr;
    if (r.status === 0 && out.includes(`Update complete: v${installedVersion} → v${next}`)
      && versionOf(inst) === next) {
      pass('the completion banner names the installed target version (#3052)');
    } else {
      fail(`the completion banner did not report v${installedVersion} → v${next} (status ${r.status}) ${tail(r)}`);
    }
    let wip = null;
    try { wip = git(inst, 'show', `refs/backup-pre-update-wip/${installedVersion}:${USER_NOTE}`); } catch { /* reported below */ }
    if (wip === 'uncommitted edit') pass('uncommitted work is saved to the WIP stash ref before the update (#915)');
    else fail(`refs/backup-pre-update-wip/${installedVersion} does not hold the uncommitted edit (got ${JSON.stringify(wip)})`);
    if (readFileSync(join(inst, USER_NOTE), 'utf-8') === 'uncommitted edit\n') pass('the uncommitted edit itself is left in place');
    else fail('the update touched an uncommitted edit outside the manifest');
    reset(inst);
  }

  // ── #2337: an uncommitted local edit to a system file is kept out of the
  //    update commit ──────────────────────────────────────────────────────
  {
    publish(next);
    const local = `${readFileSync(join(inst, DIR_SYSTEM_FILE), 'utf-8')}\n<!-- this install's own uncommitted fix -->\n`;
    writeFileSync(join(inst, DIR_SYSTEM_FILE), local);
    const r = apply(inst);
    const out = r.stdout + r.stderr;
    const bak = join(inst, `${DIR_SYSTEM_FILE}.bak`);
    if (r.status === 0 && out.includes(`${DIR_SYSTEM_FILE}  (local copy saved: ${DIR_SYSTEM_FILE}.bak)`)
      && existsSync(bak) && readFileSync(bak, 'utf-8') === local
      && readFileSync(join(inst, DIR_SYSTEM_FILE), 'utf-8') === local
      && git(inst, 'rev-parse', `HEAD:${DIR_SYSTEM_FILE}`) === git(inst, 'rev-parse', `${installedSha}:${DIR_SYSTEM_FILE}`)
      && versionOf(inst) === next) {
      pass('a kept local edit stays on disk and out of the update commit, and the rest of the update lands (#2337)');
    } else {
      fail(`the kept local edit was committed, overwritten or blocked the update (status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
    rmSync(join(inst, `${DIR_SYSTEM_FILE}.bak`), { force: true });
  }

  // ── #1998: a target path that did not materialize fails the update ───────
  {
    publish(next, { addFile: true });
    const r = apply(inst, { CO_TEST_DROP_FILE: NEW_SYSTEM_FILE });
    const out = r.stdout + r.stderr;
    const dropped = existsSync(mockLog) && readFileSync(mockLog, 'utf-8').includes(`dropped ${NEW_SYSTEM_FILE}`);
    if (dropped && r.status === 1 && out.includes(`Update incomplete: v${installedVersion} → v${next}`)
      && out.includes('  modes/pdf/') && !out.includes('Update complete')) {
      pass('a target path that did not materialize exits 1 with "Update incomplete", not "Update complete" (#1998)');
    } else {
      fail(`an unmaterialized target path did not fail the update (dropped: ${dropped}, status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
  }

  // ── The writes apply() makes before `npm install` work without js-yaml ───
  // The fixture has no node_modules, like an install whose packages are missing
  // or older than the target needs. Both writes load their rename helper lazily,
  // and a helper that reaches js-yaml fails there.
  {
    // An ESM import, as the updater does: require.resolve() also reads NODE_PATH.
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('js-yaml')"], { cwd: inst, env, encoding: 'utf-8' });
    if (!/ERR_MODULE_NOT_FOUND/.test(probe.stderr)) fail(`the fixture can import js-yaml, so the next two checks prove nothing ${tail(probe)}`);

    const IGNORE_RULE = '/e2e-guards-ignored/';
    publish(next, { ignoreRule: IGNORE_RULE });
    const r = apply(inst);
    if (r.status === 0 && !/Could not reconcile \.gitignore/.test(r.stdout + r.stderr)
      && readFileSync(join(inst, '.gitignore'), 'utf-8').split(/\r?\n/).includes(IGNORE_RULE)) {
      pass('a new upstream .gitignore rule is appended when js-yaml is not installed');
    } else {
      fail(`the new .gitignore rule was not appended without js-yaml (status ${r.status}) ${`${r.stdout}${r.stderr}`.match(/Could not reconcile.*/)?.[0] ?? tail(r)}`);
    }
    reset(inst);
  }
  {
    // The local edit is at the top and the fixture release edits the end, so
    // the overlay merges cleanly. helpers.mjs pins CAREER_OPS_ROOT to a sandbox;
    // cleared here, the overlay list is read from the installation.
    publish(next);
    const overlayList = join(inst, 'config/system-overlay.txt');
    const LOCAL_LINE = '<!-- this install\'s overlay -->';
    writeFileSync(overlayList, `${SYSTEM_FILE}\n`);
    writeFileSync(join(inst, SYSTEM_FILE), `${LOCAL_LINE}\n${readFileSync(join(inst, SYSTEM_FILE), 'utf-8')}`);
    const r = apply(inst, { CAREER_OPS_ROOT: '' });
    const merged = readFileSync(join(inst, SYSTEM_FILE), 'utf-8');
    if (r.status === 0 && versionOf(inst) === next
      && merged.startsWith(LOCAL_LINE) && merged.includes(`<!-- fixture release ${next} -->`)) {
      pass('a declared overlay is merged when js-yaml is not installed');
    } else {
      fail(`the overlay merge failed without js-yaml (status ${r.status}) ${`${r.stdout}${r.stderr}`.match(/Update stopped while writing.*/)?.[0] ?? tail(r)}`);
    }
    rmSync(overlayList, { force: true });
    reset(inst);
  }

  // The preload, not a real curl or npm, answered the updater.
  {
    const calls = existsSync(mockLog) ? readFileSync(mockLog, 'utf-8') : '';
    if (/^curl .*\/git\/ref\/heads\/main$/m.test(calls) && /^exec npm install /m.test(calls)) pass('the updater\'s curl and npm calls were answered by the test preload');
    else fail(`the preload did not answer the updater's curl and npm calls: ${JSON.stringify(calls.slice(0, 300))}`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
