// tests/reply-watch-security-guards.test.mjs — regression tests for reply-watch.mjs
// symlink/non-regular candidates/follow-ups refusal, CLI extra positional checks,
// and non-array candidates JSON rejection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'reply-watch.mjs');

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'co-rw-guards-'));
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  mkdirSync(join(data, 'reply-proposals'), { recursive: true });
  const tracker = join(data, 'applications.md');
  writeFileSync(
    tracker,
    '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n',
  );
  return { root, data, tracker };
}

function cleanEnv(root, tracker) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')),
  );
  return { ...base, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker };
}

function trySymlink(target, linkPath) {
  try {
    symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

test('reply-watch rejects excess positional args, blank operands, directory paths, and non-array JSON', (t) => {
  const fx = makeWorkspace();
  t.after(() => rmSync(fx.root, { recursive: true, force: true }));
  const env = cleanEnv(fx.root, fx.tracker);

  const c1 = join(fx.root, 'c1.json');
  const c2 = join(fx.root, 'c2.json');
  writeFileSync(c1, '[]');
  writeFileSync(c2, '[]');

  const extra = spawnSync(process.execPath, [SCRIPT, c1, c2], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /unexpected extra argument/);

  const blank = spawnSync(process.execPath, [SCRIPT, '   '], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(blank.status, 1);
  assert.match(blank.stderr, /invalid candidates file path/);

  const dirCand = join(fx.root, 'dir.json');
  mkdirSync(dirCand);
  const dirRun = spawnSync(process.execPath, [SCRIPT, dirCand], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(dirRun.status, 1);
  assert.match(dirRun.stderr, /not a regular file/);

  const objCand = join(fx.root, 'obj.json');
  writeFileSync(objCand, '{"not":"array"}');
  const objRun = spawnSync(process.execPath, [SCRIPT, objCand], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(objRun.status, 1);
  assert.match(objRun.stderr, /must contain a JSON array/);
});

test('reply-watch follows a symlinked candidates file on read and refuses only a broken or escaping link at demo creation', (t) => {
  const fx = makeWorkspace();
  t.after(() => rmSync(fx.root, { recursive: true, force: true }));
  const env = cleanEnv(fx.root, fx.tracker);

  const outside = join(fx.root, 'outside.json');
  writeFileSync(outside, '[{"message_id":"x","subject":"secret","from":"a@b.c","body_snippet":"secret"}]');
  const symCand = join(fx.root, 'sym-cand.json');
  if (!trySymlink(outside, symCand)) {
    t.skip('symlink creation requires elevated privilege on Windows');
    return;
  }
  const symRun = spawnSync(process.execPath, [SCRIPT, symCand], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(symRun.status, 0, symRun.stderr);
  assert.doesNotMatch(symRun.stderr, /refusing symlink candidates file/);
  assert.equal(readFileSync(outside, 'utf8'), '[{"message_id":"x","subject":"secret","from":"a@b.c","body_snippet":"secret"}]');

  // With no reply-proposals/ dir the demo file would be created. A link that
  // resolves to a regular file inside the workspace is that file already, so it
  // is accepted; only a broken or escaping link is refused.
  rmSync(join(fx.data, 'reply-proposals'), { recursive: true, force: true });
  const defaultCand = join(fx.data, 'reply-candidates.json');
  const insideTarget = join(fx.data, 'linked-candidates.json');
  writeFileSync(insideTarget, '[{"message_id":"linked","subject":"linked","from":"a@b.c","body_snippet":"x"}]');
  if (trySymlink(insideTarget, defaultCand)) {
    const linkedRun = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(linkedRun.status, 0, linkedRun.stderr);
    assert.doesNotMatch(linkedRun.stderr, /refusing symlink candidates file/);
    assert.match(readFileSync(insideTarget, 'utf8'), /"message_id": ?"linked"/);
  } else {
    t.skip('symlink creation requires elevated privilege on Windows');
    return;
  }
  rmSync(defaultCand, { force: true });

  // A sibling directory whose name starts with two dots is still inside the
  // workspace: only a real parent segment escapes it.
  const dottedDir = join(fx.root, '..archive');
  mkdirSync(dottedDir, { recursive: true });
  const dottedTarget = join(dottedDir, 'linked.json');
  writeFileSync(dottedTarget, '[{"message_id":"dotted","subject":"d","from":"a@b.c","body_snippet":"x"}]');
  if (trySymlink(dottedTarget, defaultCand)) {
    const dottedRun = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(dottedRun.status, 0, dottedRun.stderr);
    assert.doesNotMatch(dottedRun.stderr, /outside the workspace/);
    rmSync(defaultCand, { force: true });
  }

  const danglingTarget = join(fx.root, 'dangling-target.json');
  assert.equal(trySymlink(danglingTarget, defaultCand), true);
  const defRun = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(defRun.status, 1);
  assert.match(defRun.stderr, /refusing symlink candidates file/);
  rmSync(defaultCand, { force: true });

  // A link that leaves the workspace is refused at demo creation too.
  const elsewhere = mkdtempSync(join(tmpdir(), 'co-rw-outside-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const escapingTarget = join(elsewhere, 'candidates.json');
  writeFileSync(escapingTarget, '[]');
  if (trySymlink(escapingTarget, defaultCand)) {
    const escapeRun = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(escapeRun.status, 1);
    assert.match(escapeRun.stderr, /outside the workspace/);
  }
});

test('reply-watch follows a symlinked follow-ups.md on read', (t) => {
  const fx = makeWorkspace();
  t.after(() => rmSync(fx.root, { recursive: true, force: true }));
  const env = cleanEnv(fx.root, fx.tracker);

  const cand = join(fx.root, 'c.json');
  writeFileSync(cand, '[]');
  const outsideFu = join(fx.root, 'outside-fu.md');
  writeFileSync(outsideFu, '# Follow-ups\n');
  const fuLink = join(fx.data, 'follow-ups.md');
  if (!trySymlink(outsideFu, fuLink)) {
    t.skip('symlink creation requires elevated privilege on Windows');
    return;
  }
  const res = spawnSync(process.execPath, [SCRIPT, cand], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /refusing non-regular follow-ups file/);
});
