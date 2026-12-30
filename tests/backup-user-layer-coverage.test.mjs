// tests/backup-user-layer-coverage.test.mjs — a backup holds the User Layer
// files DATA_CONTRACT.md lists.
//
// backup.mjs took its file list from USER_PATHS alone. That list leaves out
// config/benchmarks.yml, so the run printed "Copied" and exited 0 without it.
// The file is gitignored: the backup is its only other copy. The other User
// Layer paths USER_PATHS leaves out stay out on purpose (LEFT_OUT_USER_PATHS in
// backup.mjs), and the run names each one it finds: it used to print "Copied"
// and exit 0 with nothing to say that it had skipped them.
//
// Run: node --test tests/backup-user-layer-coverage.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEFT_OUT_USER_PATHS, backupPaths, runBackup } from '../backup.mjs';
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

test('the benchmark overrides, which USER_PATHS leaves out, are copied', () => {
  const files = {
    'cv.md': '# CV\n',
    'config/benchmarks.yml': 'response_rate: 1\n',
  };
  const dest = backup('contract', files);
  for (const [rel, content] of Object.entries(files)) {
    assert.ok(existsSync(join(dest, rel)), `${rel} is in the backup`);
    assert.equal(readFileSync(join(dest, rel), 'utf-8'), content, rel);
  }
});

test('a folder named like the benchmark file is not copied', () => {
  const dest = backup('folder', {
    'cv.md': '# CV\n',
    'config/benchmarks.yml/notes.txt': 'not a benchmark file\n',
  });
  assert.ok(existsSync(join(dest, 'cv.md')));
  assert.ok(!existsSync(join(dest, 'config/benchmarks.yml')));
});

test('a named pipe at the benchmark path is not opened', { skip: process.platform === 'win32' }, () => {
  const root = join(tmp, 'pipe');
  mkdirSync(join(root, 'config'), { recursive: true });
  const made = spawnSync('mkfifo', [join(root, 'config/benchmarks.yml')]);
  if (made.status !== 0) return; // no mkfifo here
  assert.ok(!backupPaths(root).includes('config/benchmarks.yml'));
});

// chmod does not lock a folder on Windows, or against root.
const canLock = process.platform !== 'win32' && process.getuid?.() !== 0;
test('a config folder that cannot be read fails that file and still copies the rest', { skip: !canLock }, () => {
  const root = join(tmp, 'locked');
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'cv.md'), '# CV\n');
  writeFileSync(join(root, 'config/benchmarks.yml'), 'response_rate: 1\n');
  chmodSync(join(root, 'config'), 0o000);
  const dest = join(tmp, 'locked-backup');
  let result;
  try {
    result = spawnSync(process.execPath, [join(ROOT, 'backup.mjs'), '--dest', dest, '--json'], {
      cwd: ROOT,
      encoding: 'utf-8',
      timeout: 60_000,
      env: {
        ...process.env,
        CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '',
        CAREER_OPS_PROFILE: '', CAREER_OPS_BACKUP_DIR: '',
      },
    });
  } finally {
    chmodSync(join(root, 'config'), 0o755);
  }
  assert.equal(result.status, 1, describeSpawn(result));
  assert.ok(existsSync(join(dest, 'cv.md')), 'cv.md is still copied');
  // The benchmark file itself is reported, not dropped from the list unseen.
  const failure = JSON.parse(result.stdout).failed.find((f) => f.path === 'config/benchmarks.yml');
  assert.match(failure?.error ?? '', /EACCES/, describeSpawn(result));
});

test('the fact-check file is not copied, so a restore cannot bring back an allowance', () => {
  const dest = backup('facts', {
    'cv.md': '# CV\n',
    'config/cv-facts.json': '{"allow":[]}\n',
  });
  assert.ok(existsSync(join(dest, 'cv.md')));
  assert.ok(!existsSync(join(dest, 'config/cv-facts.json')));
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

// runBackup() reads CAREER_OPS_PROFILE, so the developer's own is cleared for the call.
function warningsFor(name, files) {
  const root = join(tmp, name);
  for (const [rel, content] of Object.entries({ 'cv.md': '# CV\n', ...files })) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  const ambientProfile = process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    const result = runBackup({ dataRoot: root, dest: join(tmp, `${name}-backup`) });
    assert.deepEqual(result.failed, []);
    // A developer's own config/local-paths.txt in the checkout adds a warning.
    return { ...result, warnings: result.warnings.filter((w) => !w.includes('in the checkout is not read')) };
  } finally {
    if (ambientProfile !== undefined) process.env.CAREER_OPS_PROFILE = ambientProfile;
  }
}

for (const [i, path] of Object.keys(LEFT_OUT_USER_PATHS).entries()) {
  test(`the run says it left out ${path}`, () => {
    const file = path === 'batch/tracker-additions' ? `${path}/001-acme.tsv` : path;
    const { copied, warnings } = warningsFor(`left-out-${i}`, { [file]: 'x\n' });
    assert.equal(copied, 1, 'only cv.md is copied');
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.ok(warnings[0].includes(path) && warnings[0].includes('not copied'), warnings[0]);
  });
}

test('the command prints what it left out, with --quiet and in --json too', () => {
  const root = join(tmp, 'cli');
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'cv.md'), '# CV\n');
  writeFileSync(join(root, 'config/cv-facts.json'), '{"allow":[]}\n');
  const run = (flag) => spawnSync(process.execPath, [join(ROOT, 'backup.mjs'), '--dest', join(tmp, 'cli-backup'), flag], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '',
      CAREER_OPS_PROFILE: '', CAREER_OPS_BACKUP_DIR: '',
    },
  });
  const quiet = run('--quiet');
  assert.equal(quiet.status, 0, describeSpawn(quiet));
  assert.match(quiet.stderr, /config\/cv-facts\.json not copied/);
  const json = run('--json');
  assert.equal(json.status, 0, describeSpawn(json));
  assert.ok(JSON.parse(json.stdout).warnings.some((w) => w.includes('config/cv-facts.json not copied')), json.stdout);
});

test('nothing is reported when there is nothing to leave out', () => {
  const { warnings } = warningsFor('nothing-left-out', {
    'data/applications.md': '# Tracker\n',
    'data/status-log.tsv': 'x\n',
    'batch/tracker-additions/.gitkeep': '',
    'batch/tracker-additions/merged/000-globex.tsv': 'x\n',
  });
  assert.deepEqual(warnings, []);
});

test('a left-out path the user declares is copied and not reported', () => {
  const { warnings } = warningsFor('declared', {
    'config/local-paths.txt': 'config/cv-facts.json\nbatch/tracker-additions/001-acme.tsv\n',
    'config/cv-facts.json': '{"allow":[]}\n',
    'batch/tracker-additions/001-acme.tsv': 'x\n',
    'batch/tracker-additions/002-globex.tsv': 'x\n',
  });
  assert.ok(existsSync(join(tmp, 'declared-backup/config/cv-facts.json')));
  assert.ok(existsSync(join(tmp, 'declared-backup/batch/tracker-additions/001-acme.tsv')));
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], /^1 pending tracker row file\(s\)/);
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

  // backupPaths() runs in this process, where CAREER_OPS_PROFILE would make it
  // read the developer's own profile: clear it for the call.
  const ambientProfile = process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_PROFILE;
  let covered;
  try {
    covered = backupPaths(join(tmp, 'none'));
  } finally {
    if (ambientProfile !== undefined) process.env.CAREER_OPS_PROFILE = ambientProfile;
  }
  const missing = rows
    // Files under templates/ are found by name, not by path (tests/backup.test.mjs).
    .filter((row) => !row.startsWith('templates/'))
    .filter((row) => {
      const path = row.replace(/\/?\*.*$/, '').replace(/\/+$/, '');
      // A path left out on purpose counts only because the run reports it (tests above).
      return !Object.hasOwn(LEFT_OUT_USER_PATHS, path) && !covered.some((p) => path === p || path.startsWith(`${p}/`));
    });
  assert.deepEqual(missing, []);
});
