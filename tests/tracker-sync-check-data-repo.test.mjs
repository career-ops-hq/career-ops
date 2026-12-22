import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTrackerSync, gitBlameTimestamp } from '../tracker-sync-check.mjs';
import { sealProcessGitEnv } from './helpers.mjs';

// Before the first git command: the fixture and gitBlameTimestamp's own git
// calls both inherit process.env.
sealProcessGitEnv();

// A data folder versioned in its own git repository, apart from the code
// checkout (the private-repo backup pattern). Tier 2 rows are blamed there.
function makeDataRepo() {
  const root = mkdtempSync(join(tmpdir(), 'tracker-sync-data-repo-'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data/applications.md'), [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 102 | 2026-05-01 | Northwind Traders | Program Coordinator | 4.0/5 | Discarded | ❌ | | |',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'data/active-interviews.md'), [
    '# Active Interviews',
    '',
    '| Company | Role | Round | Date/Time | Interviewer | Status | Notes |',
    '|---------|------|-------|-----------|-------------|--------|-------|',
    '| Northwind Traders | Program Coordinator | Final | 2026-05-20 | HM | Rejected | #102 in tracker |',
    '',
  ].join('\n'));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'data');
  return root;
}

test('gitBlameTimestamp blames a file in the git repository that holds it', (t) => {
  const root = makeDataRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stamp = gitBlameTimestamp(join(root, 'data/applications.md'), 5);
  assert.match(String(stamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('an inherited GIT_DIR does not redirect the blame to another repository', (t) => {
  const root = makeDataRepo();
  const other = makeDataRepo();
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = join(other, '.git');
  t.after(() => {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
  const stamp = gitBlameTimestamp(join(root, 'data/applications.md'), 5);
  assert.match(String(stamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('a Tier 2 row in a separately versioned data folder carries both timestamps', (t) => {
  const root = makeDataRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = checkTrackerSync({
    appsFile: join(root, 'data/applications.md'),
    interviewsFile: join(root, 'data/active-interviews.md'),
  });
  assert.equal(report.summary.tier2, 1);
  const row = report.mismatches[0];
  assert.equal(row.resolution, 'needs-review-tier2');
  assert.notEqual(row.applicationsLastModified, null);
  assert.notEqual(row.activeInterviewsLastModified, null);
});
