/*
 * updater-rollback-dirty-guard.test.mjs — rollback over uncommitted edits.
 *
 * Rollback checks the backup's system files out over the ones on disk. It
 * refuses when one of those files has uncommitted changes, unless `--force` is
 * given; then it copies each such file into a directory of its own first, so
 * a second forced rollback never replaces the first one's copies.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_MODULE, STAGED_UPDATE_REF, overlayBaseRefForBackup, rollbackDirtyFiles, saveRollbackBackups, targetRefForBackup } from '../update-system.mjs';
import { fail, makeUpdaterRepo, pass, rmSync, sealProcessGitEnv } from './helpers.mjs';

sealProcessGitEnv();

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const updaterSource = readFileSync(join(ROOT, 'update-system.mjs'), 'utf8');

console.log('\n🧪 Testing updater rollback over uncommitted edits...');

function check(condition, ok, bad) {
  if (condition) pass(ok);
  else fail(bad);
}

function put(dir, path, bytes) {
  const destination = join(dir, ...path.split('/'));
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
}

function putManifest(dir, paths) {
  const body = `[\n${[...paths, MANIFEST_MODULE].map((path) => `  ${JSON.stringify(path)},`).join('\n')}\n];`;
  put(dir, 'update-system.mjs', updaterSource);
  put(dir, MANIFEST_MODULE, `export const SYSTEM_PATHS = ${body}\nObject.freeze(SYSTEM_PATHS);\n`);
}

function runRollback(dir, ...args) {
  return runRollbackWith({}, dir, ...args);
}

function runRollbackWith(extraEnv, dir, ...args) {
  const env = { ...process.env, CAREER_OPS_GIT_TIMEOUT_MS: '10000', ...extraEnv };
  // Drop repository-location overrides, but keep the GIT_CONFIG_* pins
  // sealProcessGitEnv() set, so the child never reads the developer's config.
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') && !key.startsWith('GIT_CONFIG')) delete env[key];
  }
  const result = spawnSync(process.execPath, ['update-system.mjs', 'rollback', ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
  return { ...result, output: `${result.stdout || ''}\n${result.stderr || ''}` };
}

function rollbackRuns(dir) {
  try {
    return readdirSync(join(dir, '.git', 'career-ops', 'rollback')).sort();
  } catch {
    return [];
  }
}

const read = (dir, path) => readFileSync(join(dir, ...path.split('/')), 'utf8');

// ── 1. Which files count as dirty ──
{
  const entries = [
    { code: ' M', path: 'system/edited.txt' },
    { code: '??', path: 'system/untracked-restore.txt' },
    { code: '!!', path: 'system/ignored-restore.txt' },
    { code: ' M', path: 'target-only-edited.mjs' },
    { code: '??', path: 'target-only-untracked.mjs' },
    { code: ' M', path: 'cv.md' },
    { code: 'R ', path: 'system/renamed-to.txt' },
    { code: 'R ', path: 'system/renamed-from.txt', renameOrigin: true },
  ];
  const restore = ['system/edited.txt', 'system/untracked-restore.txt', 'system/ignored-restore.txt', 'system/renamed-from.txt', 'system/clean.txt'];
  const removable = ['target-only-edited.mjs', 'target-only-untracked.mjs'];
  const dirty = rollbackDirtyFiles(entries, restore, removable);
  check(
    JSON.stringify(dirty) === JSON.stringify(['system/edited.txt', 'system/ignored-restore.txt', 'system/untracked-restore.txt', 'target-only-edited.mjs']),
    'edited, untracked and ignored restore paths and edited target-only files are dirty; the rest are not',
    `wrong dirty set: ${JSON.stringify(dirty)}`,
  );
}

// ── 2. Real CLI: refuse without --force, save per-run copies with it ──
{
  const fixture = makeUpdaterRepo({ prefix: 'co-rollback-dirty-' });
  const { dir, g } = fixture;
  const backup = 'backup-pre-update-1.2.3-20260907T120000Z';
  try {
    putManifest(dir, ['update-system.mjs', 'system/']);
    put(dir, 'system/a.txt', 'backup\n');
    put(dir, 'cv.md', 'user cv\n');
    g('add', '-A');
    g('commit', '-qm', 'backup state');
    g('branch', backup);
    put(dir, 'system/a.txt', 'target\n');
    g('add', '-A');
    g('commit', '-qm', 'target state');
    g('update-ref', targetRefForBackup(backup), 'HEAD');
    const targetHead = g('rev-parse', 'HEAD');

    // A user-layer edit is not rollback's to touch, so it never blocks it.
    put(dir, 'cv.md', 'user cv edited\n');
    put(dir, 'system/a.txt', 'local edit 1\n');
    const refused = runRollback(dir);
    check(
      refused.status === 1
        && refused.output.includes('system/a.txt')
        && refused.output.includes('--force')
        && !refused.output.includes('cv.md'),
      'rollback over a dirty system file refuses and names the file',
      `dirty rollback was not refused: status ${refused.status}, output ${JSON.stringify(refused.output)}`,
    );
    check(
      read(dir, 'system/a.txt') === 'local edit 1\n' && g('rev-parse', 'HEAD') === targetHead && rollbackRuns(dir).length === 0,
      'the refused rollback changed nothing',
      'the refused rollback changed the file, HEAD or wrote a backup',
    );

    const first = runRollback(dir, '--force');
    check(
      first.status === 0 && read(dir, 'system/a.txt') === 'backup\n' && read(dir, 'cv.md') === 'user cv edited\n',
      'rollback --force restores the backup and leaves the user layer alone',
      `forced rollback failed: status ${first.status}, output ${JSON.stringify(first.output)}`,
    );

    put(dir, 'system/a.txt', 'local edit 2\n');
    const second = runRollback(dir, '--force');
    const runs = rollbackRuns(dir);
    const saved = runs.map((run) => read(dir, `.git/career-ops/rollback/${run}/system/a.txt`)).sort();
    check(
      second.status === 0
        && runs.length === 2
        && JSON.stringify(saved) === JSON.stringify(['local edit 1\n', 'local edit 2\n'])
        && runs.every((run) => first.output.includes(run) || second.output.includes(run)),
      'two forced rollbacks keep both backups, each in its own printed directory',
      `backups were lost or merged: runs ${JSON.stringify(runs)}, saved ${JSON.stringify(saved)}, output ${JSON.stringify(second.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A two-commit fixture: `backup` holds the backup branch's tree, `target`
// what the update wrote over it. Returns the repo with the target committed
// and paired to the backup.
function seed(prefix, backup, target) {
  const fixture = makeUpdaterRepo({ prefix });
  const { dir, g } = fixture;
  const branch = 'backup-pre-update-1.2.3-20260907T120000Z';
  putManifest(dir, ['update-system.mjs', 'system/']);
  for (const [path, bytes] of Object.entries(backup)) put(dir, path, bytes);
  g('add', '-A');
  g('commit', '-qm', 'backup state');
  g('branch', branch);
  for (const [path, bytes] of Object.entries(target)) {
    if (bytes === null) g('rm', '-rq', '--', path);
    else put(dir, path, bytes);
  }
  g('add', '-A');
  g('commit', '-qm', 'target state');
  g('update-ref', targetRefForBackup(branch), 'HEAD');
  return fixture;
}

// ── 3. Real CLI: an ignored file at a restore path is dirty too ──
{
  const { dir, g } = seed('co-rollback-ignored-', { 'system/a.txt': 'backup\n' }, { 'system/a.txt': null });
  try {
    put(dir, '.git/info/exclude', 'system/a.txt\n');
    put(dir, 'system/a.txt', 'ignored local bytes\n');
    const refused = runRollback(dir);
    check(
      refused.status === 1 && refused.output.includes('system/a.txt') && read(dir, 'system/a.txt') === 'ignored local bytes\n',
      'an ignored file rollback would overwrite blocks it and stays as it was',
      `ignored file was not protected: status ${refused.status}, output ${JSON.stringify(refused.output)}`,
    );
    const forced = runRollback(dir, '--force');
    const [run] = rollbackRuns(dir);
    check(
      forced.status === 0 && read(dir, 'system/a.txt') === 'backup\n'
        && read(dir, `.git/career-ops/rollback/${run}/system/a.txt`) === 'ignored local bytes\n',
      'rollback --force saves the ignored file before restoring the backup',
      `forced rollback over an ignored file: status ${forced.status}, output ${JSON.stringify(forced.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 3b. Real CLI: a rollback cut short leaves its choice to the older updater ──
//    An updater from before the links between runs takes the newest paired
//    backup, so the backup the rollback chose is recorded again as the newest
//    one before the first write. No other backup loses its pairing.
{
  const { dir, g } = seed('co-rollback-cut-short-', { 'system/a.txt': 'backup\n', 'update-system.mjs': `${updaterSource}// the backup's updater\n` }, { 'system/a.txt': 'target\n', 'update-system.mjs': updaterSource });
  try {
    const first = 'backup-pre-update-1.2.3-20260907T120000Z';
    const older = 'backup-pre-update-1.2.3-20260906T120000Z';
    const between = 'backup-pre-update-1.2.3-20260908T120000Z';
    const retry = 'backup-pre-update-1.2.3-20260909T120000Z';
    for (const branch of [older, between, retry]) {
      g('branch', branch, 'HEAD');
      g('update-ref', targetRefForBackup(branch), 'HEAD');
    }
    g('update-ref', `refs/backup-pre-update-continues/${retry}/${first}`, first);
    // An independent update's backup, with a target of its own.
    g('update-ref', targetRefForBackup(between), older);
    g('update-ref', overlayBaseRefForBackup(first), older);
    const paired = () => g('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/backup-pre-update-target/').split('\n');
    // The backups recorded since, and whether an updater that knows no links
    // would restore the chosen commit, with its target and overlay base.
    const added = () => paired().filter((branch) => ![older, first, between, retry].includes(branch));
    const recordedAgain = () => {
      const [again, ...more] = added();
      return again !== undefined && more.length === 0 && again.slice(-16) > retry.slice(-16)
        && g('rev-parse', again) === g('rev-parse', first)
        && g('rev-parse', targetRefForBackup(again)) === g('rev-parse', targetRefForBackup(first))
        && g('rev-parse', overlayBaseRefForBackup(again)) === g('rev-parse', older);
    };
    const pairs = () => g('for-each-ref', 'refs/backup-pre-update-target/');
    const pairsBefore = pairs();
    const othersKept = () => pairsBefore.split('\n').every((line) => pairs().split('\n').includes(line));

    put(dir, 'system/a.txt', 'local edit\n');
    const refused = runRollback(dir);
    check(
      refused.status === 1 && pairs() === pairsBefore,
      'a rollback that refuses leaves the backups as they are',
      `refused rollback: status ${refused.status}, paired ${paired()}`,
    );
    put(dir, 'system/a.txt', 'target\n');

    writeFileSync(join(dir, '.git', 'index.lock'), '');
    const locked = runRollback(dir);
    rmSync(join(dir, '.git', 'index.lock'), { force: true });
    check(
      locked.status === 1 && locked.output.includes(`Rolling back to: ${first}`) && /could not restore checkout batch/.test(locked.output)
        && read(dir, 'update-system.mjs') === updaterSource && othersKept() && recordedAgain(),
      'a rollback that could not restore anything leaves every backup paired with its own target, and the one it chose recorded again as the newest',
      `index locked: status ${locked.status}, paired ${paired()}, output ${JSON.stringify(locked.output)}`,
    );

    // git restores the files, the updater among them, and then fails.
    if (process.platform !== 'win32') {
      const shimDir = join(dir, '.git', 'git-shim');
      mkdirSync(shimDir);
      const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
      writeFileSync(join(shimDir, 'git'), `#!/bin/sh\n"${realGit}" "$@" || exit\ncase "$*" in *"checkout "*" -- "*) echo "fatal: fixture checkout failure" >&2; exit 128 ;; esac\n`);
      chmodSync(join(shimDir, 'git'), 0o755);
      const cut = runRollbackWith({ PATH: `${shimDir}${delimiter}${process.env.PATH}` }, dir);
      check(
        cut.status === 1 && cut.output.includes(`Rolling back to: ${added()[0]}`) && /fixture checkout failure/.test(cut.output)
          && read(dir, 'update-system.mjs') !== updaterSource && othersKept() && recordedAgain(),
        'a rollback cut short once the backup\'s updater is back: the newest paired backup is the one it chose, recorded once, and no other lost its target',
        `cut short: status ${cut.status}, paired ${paired()}, output ${JSON.stringify(cut.output)}`,
      );
    }
    const again = runRollback(dir, '--force');
    check(
      again.status === 0 && othersKept() && recordedAgain() && again.output.includes(`Rolling back to: ${added()[0]}`) && read(dir, 'system/a.txt') === 'backup\n',
      'the same rollback run again restores the same backup',
      `again: status ${again.status}, output ${JSON.stringify(again.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 3d. Real CLI: the backups change while the rollback runs ──
//    An update in another checkout of the repository has a lock of its own. It
//    can record a newer backup, prune the chosen one or, like any git command,
//    move its branch. A git shim does that after the rollback made its choice.
if (process.platform !== 'win32') {
  const first = 'backup-pre-update-1.2.3-20260907T120000Z';
  const other = 'backup-pre-update-1.2.3-20260909T120000Z';
  for (const [what, change] of [
    ['pruned', `"$G" update-ref -d refs/heads/${first} && "$G" update-ref -d ${targetRefForBackup(first)} && "$G" update-ref -d ${overlayBaseRefForBackup(first)}`],
    ['moved', `"$G" update-ref refs/heads/${first} HEAD`],
  ]) {
    const { dir, g } = seed('co-rollback-concurrent-', { 'system/a.txt': 'backup\n' }, { 'system/a.txt': 'target\n' });
    try {
      const commit = g('rev-parse', first);
      const target = g('rev-parse', targetRefForBackup(first));
      g('update-ref', overlayBaseRefForBackup(first), commit);
      const shimDir = join(dir, '.git', 'git-shim');
      mkdirSync(shimDir);
      const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
      writeFileSync(join(shimDir, 'git'), [
        '#!/bin/sh',
        `G="${realGit}"`,
        `if [ "$*" = "ls-files -z" ] && [ ! -e "${shimDir}/done" ]; then`,
        `  : > "${shimDir}/done"`,
        `  { "$G" update-ref refs/heads/${other} HEAD && "$G" update-ref ${targetRefForBackup(other)} ${commit} && ${change}; } >&2 || exit 1`,
        'fi',
        'exec "$G" "$@"',
        '',
      ].join('\n'));
      chmodSync(join(shimDir, 'git'), 0o755);
      const result = runRollbackWith({ PATH: `${shimDir}${delimiter}${process.env.PATH}` }, dir);
      const again = (result.output.match(/Recorded \S+ again as (\S+),/) || [])[1];
      const at = (ref) => g('for-each-ref', '--format=%(objectname)', ref);
      check(
        result.status === 0 && result.output.includes(`Rolling back to: ${first}`) && read(dir, 'system/a.txt') === 'backup\n'
          && again !== undefined && again.slice(-16) > other.slice(-16) && at(`refs/heads/${again}`) === commit && at(targetRefForBackup(again)) === target
          && at(overlayBaseRefForBackup(again)) === commit && at('refs/career-ops/overlay-base') === commit && at(targetRefForBackup(other)) === commit,
        `the chosen backup is ${what} and a newer one is made during the rollback: the commit, target and overlay base read at the start are restored and recorded again`,
        `${what}: status ${result.status}, again ${again}, output ${JSON.stringify(result.output)}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

// ── 3e. Real CLI: recording the backup again fails ──
//    The pairing is refused here (a reference-transaction hook). The branch is
//    not left behind either: a later update would count it among those it keeps.
{
  const { dir, g } = seed('co-rollback-record-fails-', { 'system/a.txt': 'backup\n' }, { 'system/a.txt': 'target\n' });
  try {
    const first = 'backup-pre-update-1.2.3-20260907T120000Z';
    const retry = 'backup-pre-update-1.2.3-20260909T120000Z';
    g('branch', retry, 'HEAD');
    g('update-ref', targetRefForBackup(retry), 'HEAD');
    g('update-ref', `refs/backup-pre-update-continues/${retry}/${first}`, first);
    const refs = () => g('for-each-ref');
    const before = refs();
    put(dir, '.git/test-hooks/reference-transaction', '#!/bin/sh\n[ "$1" = prepared ] || exit 0\nif grep -q refs/backup-pre-update-target/; then echo "fixture: refused" >&2; exit 1; fi\nexit 0\n');
    chmodSync(join(dir, '.git', 'test-hooks', 'reference-transaction'), 0o755);
    g('config', 'core.hooksPath', join(dir, '.git', 'test-hooks').replaceAll('\\', '/'));
    const result = runRollback(dir);
    check(
      result.status === 1 && /Rollback failed/.test(result.output) && /fixture: refused/.test(result.output)
        && refs() === before && read(dir, 'system/a.txt') === 'target\n' && g('status', '--porcelain') === '',
      'a backup that cannot be recorded again stops the rollback before it writes a file, and leaves no branch behind',
      `record refused: status ${result.status}, refs ${JSON.stringify(refs())}, output ${JSON.stringify(result.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 3c. Real CLI: backup names the pairing does not know ──
//    Only backup-pre-update-<version>-<timestamp> can be paired. A newer
//    branch with another name is ignored, and one can itself be the backup.
{
  const { dir, g } = seed('co-rollback-other-names-', { 'system/a.txt': 'backup\n' }, { 'system/a.txt': 'target\n' });
  try {
    const chosen = 'backup-pre-update-1.2.3-20260907T120000Z';
    const backupCommit = g('rev-parse', chosen);
    const targetCommit = g('rev-parse', 'HEAD');
    g('branch', 'backup-pre-update-manual-20260910T120000Z', 'HEAD');
    const besideManual = runRollback(dir);
    check(
      besideManual.status === 0 && besideManual.output.includes(`Rolling back to: ${chosen}`) && read(dir, 'system/a.txt') === 'backup\n',
      'a newer backup branch with a name of its own does not stop the rollback to the paired one',
      `manual branch: status ${besideManual.status}, output ${JSON.stringify(besideManual.output)}`,
    );

    for (const only of ['backup-pre-update-1.2.3', 'backup-pre-update-manual-20260910T120000Z']) {
      g('reset', '-q', '--hard', targetCommit);
      for (const branch of g('for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*').split('\n')) g('branch', '-qD', branch);
      g('for-each-ref', '--format=%(refname)', 'refs/backup-pre-update-target/').split('\n').filter(Boolean).forEach((ref) => g('update-ref', '-d', ref));
      g('branch', only, backupCommit);
      const alone = runRollback(dir);
      check(
        alone.status === 0 && alone.output.includes(`Rolling back to: ${only}`) && read(dir, 'system/a.txt') === 'backup\n',
        `rollback restores ${only} when it is the only backup`,
        `${only}: status ${alone.status}, output ${JSON.stringify(alone.output)}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 4. Real CLI: a target file rollback keeps does not block it ──
//    The backup has a directory where the target has a file. Rollback leaves
//    that file alone (it conflicts with the backup tree), so an edit to it
//    needs no --force.
{
  const { dir, g } = seed('co-rollback-shape-', { 'system/shape/inner.txt': 'backup\n' }, {
    'system/shape/inner.txt': null,
    'system/shape': 'target file\n',
  });
  try {
    put(dir, 'system/shape', 'local edit\n');
    const tracked = g('ls-files', '--', 'system/shape') === 'system/shape';
    const result = runRollback(dir);
    check(
      tracked && result.status === 0 && !/uncommitted changes/.test(result.output)
        && read(dir, 'system/shape') === 'local edit\n',
      'an edit to a tracked target file rollback leaves alone does not trigger the dirty refusal',
      `rollback refused or touched a file it keeps: tracked ${tracked}, status ${result.status}, output ${JSON.stringify(result.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 5. saveRollbackBackups keeps a symlink as a symlink, dangling or not ──
{
  const { dir } = makeUpdaterRepo({ prefix: 'co-rollback-links-' });
  try {
    put(dir, 'system/real.txt', 'real\n');
    let linked = true;
    try {
      symlinkSync('real.txt', join(dir, 'system', 'link.txt'));
      symlinkSync('missing.txt', join(dir, 'system', 'dangling.txt'));
    } catch {
      linked = false;
    }
    if (!linked) {
      pass('saveRollbackBackups symlink case skipped: cannot create symlinks here');
    } else {
      const { dir: run, saved } = saveRollbackBackups(['system/link.txt', 'system/dangling.txt', 'system/real.txt'], { root: dir });
      const isLink = (path) => lstatSync(join(run, ...path.split('/'))).isSymbolicLink();
      check(
        saved.length === 3
          && isLink('system/link.txt') && readlinkSync(join(run, 'system', 'link.txt')) === 'real.txt'
          && isLink('system/dangling.txt') && readlinkSync(join(run, 'system', 'dangling.txt')) === 'missing.txt'
          && !isLink('system/real.txt') && readFileSync(join(run, 'system', 'real.txt'), 'utf8') === 'real\n',
        'saveRollbackBackups saves links with their targets and regular files by content',
        `symlink backups wrong: saved ${JSON.stringify(saved)}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 6. Real CLI: an update apply left staged rolls back without --force ──
//    Off the default branch apply stages the update without committing it
//    and records the index at STAGED_UPDATE_REF. Its message offers a plain
//    `rollback` to undo it, so those staged files must not block. An edit on
//    top of the staged update, or a local edit apply preserved, still does.
function seedStaged(prefix, preserved = []) {
  const fixture = makeUpdaterRepo({ prefix });
  const { dir, g } = fixture;
  const branch = 'backup-pre-update-1.2.3-20260907T120000Z';
  putManifest(dir, ['update-system.mjs', 'system/']);
  put(dir, 'system/a.txt', 'backup a\n');
  put(dir, 'system/b.txt', 'backup b\n');
  put(dir, 'system/gone.txt', 'backup gone\n');
  g('add', '-A');
  g('commit', '-qm', 'backup state');
  g('branch', branch);
  put(dir, 'system/a.txt', 'target a\n');
  put(dir, 'system/b.txt', 'local b kept by apply\n');
  g('rm', '-q', '--', 'system/gone.txt');
  put(dir, 'system/new.txt', 'target new\n');
  g('add', '-A');
  const snapshot = g(
    '-c', 'user.name=career-ops updater', '-c', 'user.email=updater@career-ops.invalid',
    'commit-tree', g('write-tree'), '-p', g('rev-parse', 'HEAD'),
    '-m', 'career-ops staged update to v1.2.4 (uncommitted)',
    '-m', `Career-Ops-Preserved: ${JSON.stringify(preserved)}`,
  );
  g('update-ref', STAGED_UPDATE_REF, snapshot);
  g('update-ref', targetRefForBackup(branch), snapshot);
  return fixture;
}

{
  const { dir, g } = seedStaged('co-rollback-staged-');
  try {
    const result = runRollback(dir);
    const exists = (path) => g('ls-files', '--', path) !== '';
    check(
      result.status === 0
        && read(dir, 'system/a.txt') === 'backup a\n'
        && read(dir, 'system/gone.txt') === 'backup gone\n'
        && !exists('system/new.txt')
        && g('status', '--porcelain', '--untracked-files=no') === ''
        && g('for-each-ref', STAGED_UPDATE_REF) === ''
        && rollbackRuns(dir).length === 0,
      'a plain rollback undoes an update apply left staged',
      `staged update was not rolled back: status ${result.status}, output ${JSON.stringify(result.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const { dir } = seedStaged('co-rollback-staged-edited-');
  try {
    put(dir, 'system/a.txt', 'edited after apply\n');
    const result = runRollback(dir);
    check(
      result.status === 1
        && /uncommitted changes to 1 system file/.test(result.output)
        && result.output.includes('system/a.txt')
        && read(dir, 'system/a.txt') === 'edited after apply\n',
      'an edit made on top of a staged update still blocks rollback, and only that file',
      `edit on a staged update did not block alone: status ${result.status}, output ${JSON.stringify(result.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const { dir } = seedStaged('co-rollback-staged-preserved-', ['system/b.txt']);
  try {
    const result = runRollback(dir);
    check(
      result.status === 1
        && result.output.includes('system/b.txt')
        && !result.output.includes('system/a.txt')
        && read(dir, 'system/b.txt') === 'local b kept by apply\n',
      'a local edit apply preserved in the staged snapshot still blocks rollback',
      `preserved edit did not block: status ${result.status}, output ${JSON.stringify(result.output)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
