// A capture commit holds the file the save really wrote: the one a linked inbox
// opens, or the one behind a linked folder. A saved file Git does not take is
// left out and named, and never stops the rest of the commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { captureJd, commitCapture } from '../capture-jd.mjs';

// Isolate every Git subprocess, including production calls inheriting process.env,
// and every setting that moves the data root or the inbox.
for (const key of Object.keys(process.env)) {
  if (/^(GIT_|CAREER_OPS_)/i.test(key)) delete process.env[key];
}
const sandbox = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'capture-commit-link-')));
const hooks = path.join(sandbox, 'empty-hooks');
mkdirSync(hooks);
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(sandbox, 'no-global-config'),
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: hooks,
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  // captureJd() writes to the inbox this names, whatever dataRoot a test passes.
  CAREER_OPS_PIPELINE: '',
});
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const SKELETON = '# Pipeline\n\n## Pending\n\n## Processed\n';
const real = (p) => realpathSync.native(p);

/** A data repository whose inbox file is `store/pipeline.md`; nothing is committed yet. */
function repo() {
  const root = mkdtempSync(path.join(sandbox, 'data-'));
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf-8' });
  assert.equal(git('init', '-q').status, 0, 'git init');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(path.join(root, 'store'));
  writeFileSync(path.join(root, 'store', 'pipeline.md'), SKELETON);
  return { root, git };
}

/** Make `<folder>/pipeline.md` a link to `target`. Skips the test where this account cannot make a file link. */
function linkInbox(t, root, target, folder = 'data') {
  mkdirSync(path.join(root, folder));
  try {
    symlinkSync(target, path.join(root, folder, 'pipeline.md'), 'file');
  } catch (error) {
    if (!['EACCES', 'EPERM', 'ENOSYS', 'UNKNOWN'].includes(error.code)) throw error;
    t.skip(`symlinks unavailable: ${error.code}`);
    return false;
  }
  return true;
}

function commitAll(git) {
  git('add', '-A');
  assert.equal(git('commit', '-qm', 'init').status, 0, 'initial commit');
}

const inHead = (git) => git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n');
const changedTracked = (git) => git('status', '--porcelain', '--untracked-files=no').stdout.trim();
const capture = (root, slug, extra = {}) => captureJd({
  url: `https://acme.test/jobs/${slug}`, company: 'Acme', role: 'Engineer', dataRoot: root, date: '2026-11-12', commit: true, ...extra,
});

test('a capture commit holds the file a linked inbox opens, with the job text', async (t) => {
  const { root, git } = repo();
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;
  commitAll(git);

  const result = await capture(root, 'linked', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.equal('uncommitted' in result, false);
  const files = inHead(git);
  assert.ok(files.includes('store/pipeline.md'), `the row is in the commit: ${files}`);
  assert.ok(files.includes(`jds/${path.basename(result.capture)}`), `the job text is in the commit: ${files}`);
  assert.equal(changedTracked(git), '', 'nothing the capture wrote is left uncommitted');

  // The same files again: there is nothing new, and nothing was left out.
  const again = commitCapture({ dataRoot: root, files: [result.pipeline, result.capture], message: 'again' });
  assert.deepEqual(again, { committed: false, pushed: false, reason: 'nothing-to-commit' });
});

test('a URL-only capture through a linked inbox is committed', async (t) => {
  const { root, git } = repo();
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;
  commitAll(git);

  const result = await capture(root, 'url-only');

  assert.equal(result.committed, true, result.gitReason);
  assert.deepEqual(inHead(git), ['store/pipeline.md']);
  assert.equal(changedTracked(git), '');
});

test('a link Git has not seen yet is added along with the file it opens', async (t) => {
  const { root, git } = repo();
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;

  const result = await capture(root, 'new-link');

  assert.equal(result.committed, true, result.gitReason);
  assert.deepEqual(inHead(git).sort(), ['data/pipeline.md', 'store/pipeline.md']);
});

test('a linked inbox whose file is outside the repository is left out and named', async (t) => {
  const { root, git } = repo();
  const outside = path.join(mkdtempSync(path.join(sandbox, 'outside-')), 'pipeline.md');
  writeFileSync(outside, SKELETON);
  if (!linkInbox(t, root, outside)) return;
  commitAll(git);
  const uncommitted = [{ file: path.join(real(path.dirname(outside)), 'pipeline.md'), why: 'outside-repo' }];

  const withText = await capture(root, 'outside-text', { text: 'JD text' });
  assert.equal(withText.committed, true, withText.gitReason);
  assert.deepEqual(inHead(git), [`jds/${path.basename(withText.capture)}`]);
  assert.deepEqual(withText.uncommitted, uncommitted);

  const urlOnly = await capture(root, 'outside-url');
  assert.equal(urlOnly.committed, false);
  assert.equal(urlOnly.gitReason, 'files-left-out');
  assert.deepEqual(urlOnly.uncommitted, uncommitted);
});

test('the command line names a file the commit left out, with or without a commit', (t) => {
  const { root, git } = repo();
  const outside = path.join(mkdtempSync(path.join(sandbox, 'outside-')), 'pipeline.md');
  writeFileSync(outside, SKELETON);
  if (!linkInbox(t, root, outside)) return;
  commitAll(git);
  const cli = (slug, input) => spawnSync(process.execPath, [
    path.join(import.meta.dirname, '..', 'capture-jd.mjs'), '--url', `https://acme.test/jobs/${slug}`, '--company', 'Acme', '--role', 'Engineer', '--commit',
  ], { cwd: root, encoding: 'utf-8', input, env: { ...process.env, CAREER_OPS_ROOT: root } });
  const leftOut = `  commit  left out ${path.join(real(path.dirname(outside)), 'pipeline.md')} (outside the data repository)`;

  const urlOnly = cli('cli-url', '');
  assert.equal(urlOnly.status, 0, urlOnly.stderr);
  assert.match(urlOnly.stdout, /^ {2}commit {2}skipped: files-left-out$/m);
  assert.ok(urlOnly.stdout.split(/\r?\n/).includes(leftOut), urlOnly.stdout);

  const withText = cli('cli-text', 'JD text\n');
  assert.equal(withText.status, 0, withText.stderr);
  assert.match(withText.stdout, /^ {2}commit {2}[0-9a-f]{7,}$/m);
  assert.ok(withText.stdout.split(/\r?\n/).includes(leftOut), withText.stdout);
});

test('an inbox behind a linked folder is committed', async () => {
  const { root, git } = repo();
  // A junction on Windows, where it needs no privilege; a plain link elsewhere.
  // Git on Windows reads a junction as a folder with a second copy of the file.
  symlinkSync(path.join(root, 'store'), path.join(root, 'data'), 'junction');
  commitAll(git);

  const result = await capture(root, 'linked-folder', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.equal('uncommitted' in result, false);
  const files = inHead(git);
  assert.ok(files.includes('store/pipeline.md'), `the row is in the commit: ${files}`);
  assert.ok(files.includes(`jds/${path.basename(result.capture)}`), `the job text is in the commit: ${files}`);
  assert.equal(git('status', '--porcelain').stdout.trim(), '', 'nothing is left uncommitted under either name');
});

test('a new link behind a linked folder is added with the file it opens', async (t) => {
  const { root, git } = repo();
  commitAll(git);
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'), 'shelf')) return;
  symlinkSync(path.join(root, 'shelf'), path.join(root, 'data'), 'junction');

  const result = await capture(root, 'link-behind-folder');

  assert.equal(result.committed, true, result.gitReason);
  const files = inHead(git);
  assert.ok(files.includes('store/pipeline.md'), `the row is in the commit: ${files}`);
  assert.ok(files.includes('shelf/pipeline.md'), `the link is in the commit: ${files}`);
});

test('an inbox Git ignores is left out and named, and the job text is still committed', async () => {
  const { root, git } = repo();
  mkdirSync(path.join(root, 'data'));
  writeFileSync(path.join(root, 'data', 'pipeline.md'), SKELETON);
  writeFileSync(path.join(root, '.gitignore'), 'data/pipeline.md\n');
  commitAll(git);

  const result = await capture(root, 'ignored', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.deepEqual(inHead(git), [`jds/${path.basename(result.capture)}`]);
  assert.deepEqual(result.uncommitted, [{ file: path.join(real(path.join(root, 'data')), 'pipeline.md'), why: 'ignored' }]);
});

test('a linked inbox whose file Git ignores is left out and named', async (t) => {
  const { root, git } = repo();
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;
  writeFileSync(path.join(root, '.gitignore'), 'store/\n');
  commitAll(git);

  const result = await capture(root, 'ignored-target', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.deepEqual(inHead(git), [`jds/${path.basename(result.capture)}`]);
  assert.deepEqual(result.uncommitted, [{ file: path.join(real(path.join(root, 'store')), 'pipeline.md'), why: 'ignored' }]);
});

test('a link Git ignores does not stop the commit of the file it opens', async (t) => {
  const { root, git } = repo();
  commitAll(git);
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;
  writeFileSync(path.join(root, '.git', 'info', 'exclude'), 'data/\n');

  const result = await capture(root, 'ignored-link', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.equal('uncommitted' in result, false);
  assert.deepEqual(inHead(git).sort(), [`jds/${path.basename(result.capture)}`, 'store/pipeline.md']);
});

// Git refuses a file for more reasons than the two it is asked about by name:
// the outer repository tracks nothing of an inner one, and `git add` passes
// such a file over without an error.
test('a linked inbox whose file is in a repository of its own is left out and named', async (t) => {
  const { root, git } = repo();
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;
  const inner = (...args) => spawnSync('git', args, { cwd: path.join(root, 'store'), encoding: 'utf-8' });
  assert.equal(inner('init', '-q').status, 0, 'git init in store/');
  inner('add', '-A');
  assert.equal(inner('-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'inner').status, 0, 'commit in store/');
  git('add', 'data');
  assert.equal(git('commit', '-qm', 'init').status, 0, 'initial commit');

  const result = await capture(root, 'inner-repo', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.deepEqual(inHead(git), [`jds/${path.basename(result.capture)}`]);
  assert.deepEqual(result.uncommitted, [{ file: path.join(real(path.join(root, 'store')), 'pipeline.md'), why: 'not-added' }]);
});

// `git add` ends with an error for a tracked file inside a folder that a folder
// rule ignores. Git still commits such a file.
test('an inbox that is tracked inside a folder Git ignores is committed', async () => {
  const { root, git } = repo();
  git('add', '-f', 'store/pipeline.md');
  writeFileSync(path.join(root, '.gitignore'), 'store/\n');
  commitAll(git);

  const plain = commitCapture({ dataRoot: root, files: [path.join(root, 'store', 'pipeline.md')], message: 'unchanged' });
  assert.deepEqual(plain, { committed: false, pushed: false, reason: 'nothing-to-commit' });

  writeFileSync(path.join(root, 'store', 'pipeline.md'), `${SKELETON}\n- [ ] https://acme.test/jobs/tracked | Acme | Engineer\n`);
  const changed = commitCapture({ dataRoot: root, files: [path.join(root, 'store', 'pipeline.md')], message: 'capture' });
  assert.equal(changed.committed, true, changed.reason);
  assert.equal('uncommitted' in changed, false);
  assert.deepEqual(inHead(git), ['store/pipeline.md']);
});

test('a linked inbox whose file is tracked inside a folder Git ignores is committed', async (t) => {
  const { root, git } = repo();
  if (!linkInbox(t, root, path.join('..', 'store', 'pipeline.md'))) return;
  git('add', '-f', 'store/pipeline.md');
  writeFileSync(path.join(root, '.gitignore'), 'store/\n');
  commitAll(git);

  const result = await capture(root, 'tracked-in-ignored', { text: 'JD text' });

  assert.equal(result.committed, true, result.gitReason);
  assert.equal('uncommitted' in result, false);
  assert.deepEqual(inHead(git).sort(), [`jds/${path.basename(result.capture)}`, 'store/pipeline.md']);
  assert.equal(git('status', '--porcelain').stdout.trim(), '');
});

test('a new inbox whose name reads like a pattern is committed, and only that file', () => {
  const { root, git } = repo();
  mkdirSync(path.join(root, 'data'));
  writeFileSync(path.join(root, 'data', 'pipeline1.md'), SKELETON);
  commitAll(git);
  writeFileSync(path.join(root, 'data', 'pipeline1.md'), `${SKELETON}\nan edit that is not part of this commit\n`);
  writeFileSync(path.join(root, 'data', 'pipeline[1].md'), `${SKELETON}\n- [ ] https://acme.test/jobs/pattern | Acme | Engineer\n`);

  const result = commitCapture({ dataRoot: root, files: [path.join(root, 'data', 'pipeline[1].md')], message: 'capture' });

  assert.equal(result.committed, true, result.reason);
  assert.equal('uncommitted' in result, false);
  assert.deepEqual(inHead(git), ['data/pipeline[1].md']);
  assert.equal(git('status', '--porcelain').stdout.trim(), 'M data/pipeline1.md');
});

test('the commit step leaves the patterns in a Git hook of the user working', () => {
  const { root, git } = repo();
  commitAll(git);
  // The hook lets a commit through only when its own pattern finds the staged file.
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\ntest -n "$(git diff --cached --name-only -- "*.md")"\n');
  chmodSync(hook, 0o755);
  writeFileSync(path.join(root, 'store', 'pipeline.md'), `${SKELETON}\n- [ ] https://acme.test/jobs/hook | Acme | Engineer\n`);
  process.env.GIT_CONFIG_VALUE_0 = path.dirname(hook);

  let result;
  try {
    result = commitCapture({ dataRoot: root, files: [path.join(root, 'store', 'pipeline.md')], message: 'capture' });
  } finally {
    process.env.GIT_CONFIG_VALUE_0 = hooks;
  }

  assert.equal(result.committed, true, result.reason);
  assert.deepEqual(inHead(git), ['store/pipeline.md']);

  // The hook does run: it stops a commit that stages nothing its pattern finds.
  // A file that was left out is still named when the commit itself fails.
  writeFileSync(path.join(root, 'notes.txt'), 'no match for the pattern\n');
  const lane = path.join(mkdtempSync(path.join(sandbox, 'lane-')), 'pipeline.md');
  writeFileSync(lane, '- [ ] https://acme.test/jobs/lane | Acme | Engineer\n');
  process.env.GIT_CONFIG_VALUE_0 = path.dirname(hook);
  try {
    result = commitCapture({ dataRoot: root, files: [lane, path.join(root, 'notes.txt')], message: 'capture' });
  } finally {
    process.env.GIT_CONFIG_VALUE_0 = hooks;
  }
  assert.equal(result.committed, false);
  assert.match(result.reason, /^commit-failed/);
  assert.deepEqual(result.uncommitted, [{ file: path.join(real(path.dirname(lane)), 'pipeline.md'), why: 'outside-repo' }]);
});

test('a link to a folder commits the link, not what the folder holds', (t) => {
  const { root, git } = repo();
  commitAll(git);
  writeFileSync(path.join(root, 'store', 'pipeline.md'), `${SKELETON}\nan edit that is not part of this commit\n`);
  try {
    symlinkSync('store', path.join(root, 'shelf'), 'dir');
  } catch (error) {
    if (!['EACCES', 'EPERM', 'ENOSYS', 'UNKNOWN'].includes(error.code)) throw error;
    return t.skip(`symlinks unavailable: ${error.code}`);
  }

  const result = commitCapture({ dataRoot: root, files: [path.join(root, 'shelf')], message: 'capture' });

  assert.equal(result.committed, true, result.reason);
  assert.deepEqual(inHead(git), ['shelf']);
  assert.equal(changedTracked(git), 'M store/pipeline.md');
});

test('a pasted job description names the inbox its commit left out', async () => {
  const { root, git } = repo();
  mkdirSync(path.join(root, 'data'));
  writeFileSync(path.join(root, 'data', 'pipeline.md'), SKELETON);
  writeFileSync(path.join(root, '.gitignore'), 'data/pipeline.md\n');
  commitAll(git);

  const result = await captureJd({
    source: 'pasted', text: `${'A pasted job description. '.repeat(20)}\n`, company: 'Acme', role: 'Engineer', dataRoot: root, date: '2026-11-12', commit: true,
  });

  assert.equal(result.ok, true, result.error);
  assert.equal(result.committed, true, result.gitReason);
  assert.deepEqual(result.uncommitted, [{ file: path.join(real(path.join(root, 'data')), 'pipeline.md'), why: 'ignored' }]);
});

test('a link that opens nothing is committed as the link it is', (t) => {
  const { root, git } = repo();
  commitAll(git);
  if (!linkInbox(t, root, path.join('..', 'nowhere', 'pipeline.md'))) return;

  const result = commitCapture({ dataRoot: root, files: [path.join(root, 'data', 'pipeline.md')], message: 'capture' });

  assert.equal(result.committed, true, result.reason);
  assert.equal('uncommitted' in result, false);
  assert.deepEqual(inHead(git), ['data/pipeline.md']);
});

test('a lane inbox outside the repository is named when nothing else is committed', () => {
  const { root, git } = repo();
  commitAll(git);
  const lane = path.join(mkdtempSync(path.join(sandbox, 'lane-')), 'pipeline.md');
  writeFileSync(lane, '- [ ] https://acme.test/jobs/lane | Acme | Engineer\n');

  const result = commitCapture({ dataRoot: root, files: [lane], message: 'capture' });

  assert.deepEqual(result, {
    committed: false, pushed: false, reason: 'files-left-out',
    uncommitted: [{ file: path.join(real(path.dirname(lane)), 'pipeline.md'), why: 'outside-repo' }],
  });
});
