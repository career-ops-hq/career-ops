// tests/tracker-backup-per-tool.test.mjs — each tracker writer keeps its own
// backup, so running a second tool does not replace the first tool's copy.
//
// normalize-statuses, fix-report-links, dedup-tracker, merge-tracker and
// `tracker.mjs delete` all saved to applications.md.bak. A normalize followed
// by a link fix left only the link fix's copy, and the path normalize had
// printed no longer held the tracker from before the normalize.
//
// Runs the real CLIs back to back against one temp tracker; fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-07-15 | Acme | Coordinator | 3.2/5 | aplicado | ❌ | [1](../reports/001-acme-2026-07-15.md) | seed |',
  '| 2 | 2026-07-16 | Beta | Analyst | 3.9/5 | Evaluated | ❌ | — | keep |',
  '',
].join('\n');

function run(root, script, args = []) {
  const env = { ...process.env };
  for (const k of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_TRACKER_DB']) delete env[k];
  env.CAREER_OPS_ROOT = root;
  env.CAREER_OPS_TRACKER_DB = join(root, 'data', 'applications.db');
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: ROOT, env, encoding: 'utf-8', timeout: 60_000 });
  assert.equal(r.status, 0, describeSpawn(r, `${script} exited ${r.status}\n\n`));
  return r;
}

function withTracker(fn) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tracker-backup-per-tool-')));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'reports'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, TRACKER);
    fn({ root, tracker, read: (suffix = '') => readFileSync(`${tracker}${suffix}`, 'utf-8') });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('normalize, fix-report-links and delete run back to back keep three separate backups', () => withTracker(({ root, read }) => {
  const normalize = run(root, 'normalize-statuses.mjs');
  assert.match(normalize.stdout, /applications\.md\.pre-normalize\.bak/, 'normalize does not name its backup');
  const afterNormalize = read();
  assert.match(afterNormalize, /\| Applied \|/, 'normalize did not change the status');

  const fix = run(root, 'fix-report-links.mjs');
  assert.match(fix.stdout, /applications\.md\.pre-fix-links\.bak/, 'fix-report-links does not name its backup');
  const afterFix = read();
  assert.notEqual(afterFix, afterNormalize, 'fix-report-links did not change the tracker');

  run(root, 'tracker.mjs', ['delete', '--num', '2']);

  assert.equal(read('.pre-normalize.bak'), TRACKER, 'the normalize backup no longer holds the tracker from before normalize');
  assert.equal(read('.pre-fix-links.bak'), afterNormalize, 'the fix-report-links backup is not the tracker it changed');
  assert.equal(read('.pre-delete.bak'), afterFix, 'the delete backup is not the tracker it changed');
}));

// A plain `.bak` on an export target named like a backup without its extension
// would be another tool's backup path.
test('an export over a file named applications.md.pre-delete leaves the delete backup alone', () => withTracker(({ root, tracker, read }) => {
  run(root, 'tracker.mjs', ['delete', '--num', '2']);
  writeFileSync(`${tracker}.pre-delete`, 'EARLIER EXPORT\n');
  run(root, 'tracker.mjs', ['export', '--out', `${tracker}.pre-delete`]);
  assert.equal(read('.pre-delete.bak'), TRACKER, 'the export replaced the delete backup');
  assert.equal(read('.pre-delete.pre-export.bak'), 'EARLIER EXPORT\n', 'the export did not back up the file it replaced');
}));

test('a chmod 600 tracker gets backups no one else can read', { skip: process.platform === 'win32' && 'no POSIX modes on Windows' }, () => withTracker(({ root, tracker }) => {
  chmodSync(tracker, 0o600);
  run(root, 'normalize-statuses.mjs');
  run(root, 'fix-report-links.mjs');
  run(root, 'tracker.mjs', ['delete', '--num', '2']);
  run(root, 'tracker.mjs', ['export', '--out', tracker]);
  for (const suffix of ['.pre-normalize.bak', '.pre-fix-links.bak', '.pre-delete.bak', '.pre-export.bak']) {
    assert.ok(existsSync(`${tracker}${suffix}`), `no ${suffix} was written`);
    assert.equal((statSync(`${tracker}${suffix}`).mode & 0o777).toString(8), '600', `${suffix} is wider than the tracker`);
  }
}));
