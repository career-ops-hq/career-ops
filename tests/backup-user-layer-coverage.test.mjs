// tests/backup-user-layer-coverage.test.mjs — a backup holds every User Layer
// file DATA_CONTRACT.md lists.
//
// backup.mjs took its file list from USER_PATHS alone. That list leaves out
// config/cv-facts.json, config/benchmarks.yml and config/system-overlay.txt, so
// the run printed "Copied" and exited 0 without them. All three are gitignored:
// the backup is their only other copy. The same went for a tracker in the
// original root layout. batch/tracker-additions/ is the one path left out on
// purpose (see MORE_USER_FILES in backup.mjs).
//
// Run: node --test tests/backup-user-layer-coverage.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupPaths } from '../backup.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-backup-coverage-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function backup(name, files) {
  const root = join(tmp, name);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  const dest = join(tmp, `${name}-backup`);
  const result = spawnSync(process.execPath, [join(ROOT, 'backup.mjs'), '--dest', dest], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '',
      CAREER_OPS_PROFILE: '', CAREER_OPS_BACKUP_DIR: '',
    },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  return dest;
}

test('files outside USER_PATHS that the data contract calls yours are copied', () => {
  const files = {
    'cv.md': '# CV\n',
    'config/cv-facts.json': '{"allow":[]}\n',
    'config/benchmarks.yml': 'response_rate: 1\n',
    'config/system-overlay.txt': 'modes/pdf.md\n',
  };
  const dest = backup('contract', files);
  for (const [rel, content] of Object.entries(files)) {
    assert.ok(existsSync(join(dest, rel)), `${rel} is in the backup`);
    assert.equal(readFileSync(join(dest, rel), 'utf-8'), content, rel);
  }
});

test('a tracker in the root layout is copied with its status log', () => {
  const dest = backup('root-layout', {
    'cv.md': '# CV\n',
    'applications.md': '# Applications Tracker\n',
    'status-log.tsv': '1\t2026-11-02\tEvaluated\tApplied\tset-status\t\n',
  });
  assert.ok(existsSync(join(dest, 'applications.md')));
  assert.ok(existsSync(join(dest, 'status-log.tsv')));
});

test('pending tracker rows are not copied, so a restore cannot merge them again', () => {
  const dest = backup('additions', {
    'cv.md': '# CV\n',
    'batch/tracker-additions/001-acme.tsv': 'num\tcompany\n1\tAcme\n',
    'batch/tracker-additions/merged/000-globex.tsv': 'num\tcompany\n1\tGlobex\n',
  });
  assert.ok(existsSync(join(dest, 'cv.md')));
  assert.ok(!existsSync(join(dest, 'batch')));
});

test('pending tracker rows stay out when config/local-paths.txt declares them', () => {
  const dest = backup('declared-additions', {
    'cv.md': '# CV\n',
    'config/local-paths.txt': 'batch/tracker-additions/\n',
    'batch/tracker-additions/001-acme.tsv': 'num\tcompany\n1\tAcme\n',
  });
  assert.ok(existsSync(join(dest, 'config/local-paths.txt')));
  assert.ok(!existsSync(join(dest, 'batch')));
});

test('system files next to them are not copied', () => {
  const dest = backup('system', {
    'cv.md': '# CV\n',
    'config/profile.example.yml': 'example: true\n',
    'batch/batch-prompt.md': 'system prompt\n',
  });
  assert.ok(!existsSync(join(dest, 'config/profile.example.yml')));
  assert.ok(!existsSync(join(dest, 'batch')));
});

test('every path in the User Layer table is covered', () => {
  const contract = readFileSync(join(ROOT, 'DATA_CONTRACT.md'), 'utf-8');
  const table = contract.slice(contract.indexOf('## User Layer'), contract.indexOf('## System Layer'));
  const rows = [...table.matchAll(/^\| `([^`]+)`/gm)].map((m) => m[1]);
  assert.ok(rows.length > 50, `read ${rows.length} rows from the table`);

  const covered = backupPaths(join(tmp, 'none'));
  const missing = rows
    // Files under templates/ are found by name, not by path (tests/backup.test.mjs).
    .filter((row) => !row.startsWith('templates/'))
    // Left out on purpose: a restore would merge these rows again (backup.mjs).
    .filter((row) => !row.startsWith('batch/tracker-additions/'))
    .filter((row) => {
      const path = row.replace(/\/?\*.*$/, '').replace(/\/+$/, '');
      return !covered.some((p) => path === p || path.startsWith(`${p}/`));
    });
  assert.deepEqual(missing, []);
});
