/*
 * updater-rollback-dirty-guard.test.mjs — rollback over uncommitted edits.
 *
 * Rollback checks the backup's system files out over the ones on disk. It
 * refuses when one of those files has uncommitted changes, unless `--force` is
 * given; then it copies each such file into a directory of its own first, so
 * a second forced rollback never replaces the first one's copies.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_MODULE, rollbackDirtyFiles, targetRefForBackup } from '../update-system.mjs';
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
  const env = { ...process.env, CAREER_OPS_GIT_TIMEOUT_MS: '10000' };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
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
    { code: ' M', path: 'target-only-edited.mjs' },
    { code: '??', path: 'target-only-untracked.mjs' },
    { code: ' M', path: 'cv.md' },
    { code: 'R ', path: 'system/renamed-to.txt' },
    { code: 'R ', path: 'system/renamed-from.txt', renameOrigin: true },
  ];
  const restore = ['system/edited.txt', 'system/untracked-restore.txt', 'system/renamed-from.txt', 'system/clean.txt'];
  const removable = ['target-only-edited.mjs', 'target-only-untracked.mjs'];
  const dirty = rollbackDirtyFiles(entries, restore, removable);
  check(
    JSON.stringify(dirty) === JSON.stringify(['system/edited.txt', 'system/untracked-restore.txt', 'target-only-edited.mjs']),
    'edited and untracked restore paths and edited target-only files are dirty; the rest are not',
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
