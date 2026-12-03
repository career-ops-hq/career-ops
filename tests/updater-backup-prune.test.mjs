/*
 * updater-backup-prune.test.mjs — prune old updater backup branches (#8140).
 *
 * After a successful apply, only the newest three strict
 * `backup-pre-update-*` branches are kept; the older ones are deleted and
 * their paired target refs pruned. The first cases run against throwaway
 * repositories via makeUpdaterRepo; the last one pins the failure contract
 * with a stub git runner.
 */

import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import {
  KEEP_NEWEST_BACKUP_BRANCHES,
  pruneOldBackupBranches,
  pruneStaleTargetRefs,
  targetRefForBackup,
} from '../update-system.mjs';
import { fail, makeUpdaterRepo, pass, rmSync } from './helpers.mjs';

console.log('\n🧪 Testing updater backup-branch pruning (#8140)...');

function check(condition, ok, bad) {
  if (condition) pass(ok);
  else fail(bad);
}

function seedCommit(dir, g) {
  writeFileSync(join(dir, 'seed.txt'), 'seed\n');
  g('add', 'seed.txt');
  g('commit', '-qm', 'seed');
  return g('rev-parse', 'HEAD');
}

const B1 = 'backup-pre-update-1.2.3-20260101T000000Z';
const B2 = 'backup-pre-update-1.2.3-20260201T000000Z';
const B3 = 'backup-pre-update-1.2.3-20260301T000000Z';
const B4 = 'backup-pre-update-1.2.3-20260401T000000Z';
const B5 = 'backup-pre-update-1.2.3-20260501T000000Z';

function branchList(g) {
  return g('for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*')
    .split('\n').map((b) => b.trim()).filter(Boolean);
}

// ── 1. The keep-count is three ──
check(
  KEEP_NEWEST_BACKUP_BRANCHES === 3,
  'KEEP_NEWEST_BACKUP_BRANCHES is 3',
  `KEEP_NEWEST_BACKUP_BRANCHES is ${KEEP_NEWEST_BACKUP_BRANCHES}, expected 3`,
);

// ── 2. Five strict branches: the oldest two go, the newest three stay ──
{
  const { dir, g, ctx } = makeUpdaterRepo({ prefix: 'co-backup-prune-five-' });
  try {
    const commit = seedCommit(dir, g);
    for (const branch of [B1, B2, B3, B4, B5]) g('branch', branch, commit);
    const deleted = pruneOldBackupBranches(ctx);
    const remaining = branchList(g);
    check(
      deleted.length === 2 && deleted.includes(B1) && deleted.includes(B2),
      'five strict backups prune to the newest three',
      `expected [${B1}, ${B2}] deleted, got ${JSON.stringify(deleted)}`,
    );
    check(
      remaining.length === 3 && [B3, B4, B5].every((b) => remaining.includes(b)),
      'the newest three strict backups survive the prune',
      `remaining branches: ${JSON.stringify(remaining)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 3. Three strict branches: nothing is deleted ──
{
  const { dir, g, ctx } = makeUpdaterRepo({ prefix: 'co-backup-prune-three-' });
  try {
    const commit = seedCommit(dir, g);
    for (const branch of [B1, B2, B3]) g('branch', branch, commit);
    const deleted = pruneOldBackupBranches(ctx);
    check(
      deleted.length === 0 && branchList(g).length === 3,
      'three strict backups are all kept',
      `unexpected deletions: ${JSON.stringify(deleted)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 4. Non-strict names are never touched ──
{
  const { dir, g, ctx } = makeUpdaterRepo({ prefix: 'co-backup-prune-nonstrict-' });
  try {
    const commit = seedCommit(dir, g);
    const manual = 'backup-pre-update-manual';
    const versionOnly = 'backup-pre-update-1.2.3';
    const badDate = 'backup-pre-update-1.2.3-20261301T000000Z';
    for (const branch of [B1, B2, B3, B4, manual, versionOnly, badDate]) g('branch', branch, commit);
    const deleted = pruneOldBackupBranches(ctx);
    const remaining = branchList(g);
    check(
      deleted.length === 1 && deleted[0] === B1,
      'only the oldest strict backup is deleted among mixed names',
      `deleted: ${JSON.stringify(deleted)}`,
    );
    check(
      [manual, versionOnly, badDate].every((b) => remaining.includes(b)),
      'hand-made, version-only and undated backup names survive the prune',
      `remaining branches: ${JSON.stringify(remaining)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 5. The checked-out branch is never deleted ──
{
  const { dir, g, ctx } = makeUpdaterRepo({ prefix: 'co-backup-prune-current-' });
  try {
    const commit = seedCommit(dir, g);
    for (const branch of [B1, B2, B3, B4, B5]) g('branch', branch, commit);
    g('checkout', '-q', B1);
    const deleted = pruneOldBackupBranches(ctx);
    const remaining = branchList(g);
    check(
      remaining.includes(B1),
      'the checked-out backup branch survives even when it is the oldest',
      `remaining branches: ${JSON.stringify(remaining)}`,
    );
    check(
      deleted.length === 1 && deleted[0] === B2,
      'pruning skips the checked-out branch and deletes the next oldest',
      `deleted: ${JSON.stringify(deleted)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 6. Deleted branches leave stale paired refs for pruneStaleTargetRefs ──
{
  const { dir, g, ctx } = makeUpdaterRepo({ prefix: 'co-backup-prune-refs-' });
  try {
    const commit = seedCommit(dir, g);
    for (const branch of [B1, B2, B3, B4]) g('branch', branch, commit);
    for (const branch of [B1, B2, B3, B4]) g('update-ref', targetRefForBackup(branch), commit);
    pruneOldBackupBranches(ctx);
    const pruned = pruneStaleTargetRefs(ctx);
    check(
      pruned.length === 1 && pruned[0] === targetRefForBackup(B1),
      'the deleted backup leaves exactly one stale paired target ref',
      `pruned refs: ${JSON.stringify(pruned)}`,
    );
    const hasRef = (ref) => {
      try { g('show-ref', '--verify', '--quiet', ref); return true; }
      catch { return false; }
    };
    check(
      [B2, B3, B4].every((b) => hasRef(targetRefForBackup(b))),
      'kept backups keep their paired target refs',
      'a kept backup lost its paired target ref',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 7. A deletion failure propagates so the caller can warn ──
{
  const calls = [];
  const stubGit = (...args) => {
    calls.push(args);
    if (args[0] === 'branch' && args[1] === '--show-current') return 'main\n';
    if (args[0] === 'for-each-ref') return `${B1}\n${B2}\n${B3}\n${B4}\n`;
    if (args[0] === 'branch' && args[1] === '-D') throw new Error('cannot delete branch');
    return '';
  };
  let threw = false;
  try {
    pruneOldBackupBranches({ git: stubGit });
  } catch (err) {
    threw = err.message === 'cannot delete branch';
  }
  check(
    threw,
    'a failed branch deletion throws instead of passing silently',
    'pruneOldBackupBranches swallowed a deletion failure',
  );
}
