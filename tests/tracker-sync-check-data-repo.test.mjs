import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTrackerSync, gitBlameTimestamp } from '../tracker-sync-check.mjs';
import { sealProcessGitEnv } from './helpers.mjs';

// Before the first git command: the fixture and gitBlameTimestamp's own git
// calls both inherit process.env.
sealProcessGitEnv();

const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function git(root, ...args) {
  return execFileSync('git', [
    '-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
}

// Sets a variable the way a parent process would hand it down, until the test ends.
function inheritEnv(t, name, value) {
  const saved = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  });
}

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
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'data');
  return root;
}

test('gitBlameTimestamp blames a file in the git repository that holds it', (t) => {
  const root = makeDataRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stamp = gitBlameTimestamp(join(root, 'data/applications.md'), 5);
  assert.match(String(stamp), ISO_STAMP);
});

test('an inherited GIT_DIR does not redirect the blame to another repository', (t) => {
  const root = makeDataRepo();
  const other = makeDataRepo();
  inheritEnv(t, 'GIT_DIR', join(other, '.git'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
  const stamp = gitBlameTimestamp(join(root, 'data/applications.md'), 5);
  assert.match(String(stamp), ISO_STAMP);
});

test('an inherited GIT_GRAFT_FILE does not change the date of an unchanged row', (t) => {
  const root = makeDataRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'data/applications.md');
  const before = gitBlameTimestamp(tracker, 5);
  assert.match(String(before), ISO_STAMP);

  // A later commit adds a row below and leaves line 5 alone.
  appendFileSync(tracker, '| 103 | 2026-06-01 | Contoso | Analyst | 3.5/5 | Evaluated | ❌ | | |\n');
  inheritEnv(t, 'GIT_COMMITTER_DATE', new Date(Date.parse(before) + 24 * 60 * 60 * 1000).toISOString());
  git(root, 'commit', '-q', '-am', 'second row');

  // The graft declares the later commit a root, so every line would be its work.
  const graft = join(root, 'grafts');
  writeFileSync(graft, git(root, 'rev-parse', 'HEAD'));
  inheritEnv(t, 'GIT_GRAFT_FILE', graft);
  assert.equal(gitBlameTimestamp(tracker, 5), before);
});

test('an inherited GIT_CEILING_DIRECTORIES at the repository root does not hide the repository', (t) => {
  const root = makeDataRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  inheritEnv(t, 'GIT_CEILING_DIRECTORIES', root);
  const stamp = gitBlameTimestamp(join(root, 'data/applications.md'), 5);
  assert.match(String(stamp), ISO_STAMP);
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
