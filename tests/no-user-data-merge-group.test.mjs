// tests/no-user-data-merge-group.test.mjs — the no-user-data guard reports on
// merge queue entries as well as pull requests, so it can be a required check
// (#5587).
//
// The workflow's own script runs here, against a real git checkout for the
// queue and a stubbed listFiles for a pull request. Which paths it blocks is
// covered by tests/no-user-data-batch-guard.test.mjs.
//
// Run:  node --test tests/no-user-data-merge-group.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { load } from 'js-yaml';
import { ROOT } from './helpers.mjs';

const workflow = load(readFileSync(join(ROOT, '.github/workflows/no-user-data.yml'), 'utf8'));
const { steps } = workflow.jobs.guard;
const { script } = steps.find((step) => step.with?.script).with;
const AsyncFunction = (async () => {}).constructor;

const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args,
], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function write(repo, path, text) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function commit(repo) {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');
  return git(repo, 'rev-parse', 'HEAD').trim();
}

/** A repo with one queue entry on top of its base, and that entry's payload. */
function queueEntry(change) {
  const repo = mkdtempSync(join(tmpdir(), 'no-user-data-'));
  dirs.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'scan.mjs', 'export {};\n');
  write(repo, 'data/old.md', 'a file that should never have been tracked\n');
  const base_sha = commit(repo);
  change(repo);
  return { repo, merge_group: { base_sha, head_sha: commit(repo) } };
}

/** Runs the guard. Returns the failure message, or null when it passed. */
async function runGuard(payload, { cwd, prFiles } = {}) {
  let failure = null;
  await new AsyncFunction('context', 'github', 'core', 'exec', script)(
    { repo: { owner: 'o', repo: 'r' }, payload },
    {
      rest: { pulls: { listFiles: 'listFiles' } },
      paginate: async (method, { pull_number }) => {
        assert.equal(method, 'listFiles');
        assert.equal(pull_number, payload.pull_request.number);
        return prFiles;
      },
    },
    { setFailed: (message) => { failure = message; }, info: () => {} },
    { getExecOutput: async (cmd, args) => ({ stdout: execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }) },
  );
  return failure;
}

const runQueue = ({ repo, merge_group }) => runGuard({ merge_group }, { cwd: repo });

test('a queue entry that adds a user-layer file fails', async () => {
  const failure = await runQueue(queueEntry((repo) => write(repo, 'cv.md', '# me\n')));
  assert.match(failure, /Offending files:\n {2}cv\.md$/);
});

test('a queue entry that modifies or moves a file into the user layer fails', async () => {
  assert.match(await runQueue(queueEntry((repo) => write(repo, 'data/old.md', 'edited\n'))), /data\/old\.md/);
  assert.match(await runQueue(queueEntry((repo) => {
    mkdirSync(join(repo, 'reports'));
    git(repo, 'mv', 'scan.mjs', 'reports/001.md');
  })), /reports\/001\.md/);
});

test('a non-ASCII user-layer path is still recognized', async () => {
  assert.match(await runQueue(queueEntry((repo) => write(repo, 'reports/日本.md', 'x\n'))), /reports\/日本\.md/);
});

test('a queue entry that removes a user-layer file, or touches only system files, passes', async () => {
  assert.equal(await runQueue(queueEntry((repo) => rmSync(join(repo, 'data/old.md')))), null);
  assert.equal(await runQueue(queueEntry((repo) => write(repo, 'scan.mjs', 'export const x = 1;\n'))), null);
});

test('a queue base that is not on disk fails the run instead of passing', async () => {
  const { repo, merge_group } = queueEntry((r) => write(r, 'scan.mjs', 'export const x = 1;\n'));
  await assert.rejects(runQueue({ repo, merge_group: { ...merge_group, base_sha: '1'.repeat(40) } }));
});

test('a pull request is still judged on the files the API lists', async () => {
  const run = (prFiles) => runGuard({ pull_request: { number: 7 } }, { prFiles });
  assert.match(await run([{ filename: 'cv.md', status: 'added' }]), /cv\.md/);
  assert.equal(await run([{ filename: 'cv.md', status: 'removed' }, { filename: 'scan.mjs', status: 'modified' }]), null);
});

test('the workflow runs in the merge queue, and checks out only there', () => {
  assert.ok(Object.hasOwn(workflow.on, 'merge_group'));
  const checkouts = steps.filter((step) => String(step.uses).startsWith('actions/checkout@'));
  assert.equal(checkouts.length, 1);
  assert.equal(checkouts[0].if, "github.event_name == 'merge_group'", 'a pull request run must not check out fork code');
  assert.equal(checkouts[0].with['fetch-depth'], 2, 'with depth 1 the base of the entry is missing');
});
