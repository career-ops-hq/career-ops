// A save through a link has to replace the file that the link opens. The
// writers rename a new file into place, and a rename does not follow a link, so
// each one works out its target first. They did that from the text of the link:
// for bridge/../data/cv.md, where `bridge` is a linked folder, the system goes to
// the parent of the folder behind it, and the text rule to the folder beside the
// link. The save then replaced a file that nobody had opened.
//
// Run:  node --test tests/save-through-link.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT } from './helpers.mjs';
import { atomicWrite } from '../capture-jd.mjs';
import { followupsLockKey } from '../followup-seed.mjs';
import { setInboxSkip } from '../inbox-skip.mjs';
import { atomicWriteFile } from '../scan.mjs';
import { replaceUserFile, userFileWriteTarget } from '../tracker-utils.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'save-through-link-')));
after(() => rmSync(base, { recursive: true, force: true }));

const skipOnWindows = process.platform === 'win32' && 'Windows opens such a link';

// A file symlink needs a privilege on Windows that an ordinary account lacks.
const skip = (() => {
  try {
    symlinkSync('target.md', join(base, 'probe.md'));
    return false;
  } catch (err) {
    if (err.code === 'EPERM') return 'needs a file symlink, which this account cannot create (EPERM)';
    throw err;
  }
})();

const WRITERS = { replaceUserFile, 'scan.mjs atomicWriteFile': atomicWriteFile, 'capture-jd.mjs atomicWrite': atomicWrite };

/**
 * ws/<name> links to ../bridge/../data/<name>, and `bridge` to physical/inner.
 * That can mean two files: physical/data/<name>, which the filesystem opens, and
 * data/<name>, which the text names and Windows opens. Both exist, and reading
 * through the link tells which one is `opened`.
 */
function linkThroughBridge(name, content = 'opened\n') {
  const root = mkdtempSync(join(base, 'bridge-'));
  for (const dir of ['ws', 'physical/inner', 'physical/data', 'data']) mkdirSync(join(root, dir), { recursive: true });
  symlinkSync(join(root, 'physical', 'inner'), join(root, 'bridge'), 'junction');
  const link = join(root, 'ws', name);
  symlinkSync(`../bridge/../data/${name}`, link);
  const files = [join(root, 'physical', 'data', name), join(root, 'data', name)];
  for (const file of files) writeFileSync(file, file);
  const opened = readFileSync(link, 'utf8');
  const other = files.find((file) => file !== opened);
  writeFileSync(opened, content);
  writeFileSync(other, 'another file\n');
  return { root, link, opened, other };
}

for (const [name, write] of Object.entries(WRITERS)) {
  test(`${name} saves to the file that the link opens`, { skip }, () => {
    const { link, opened, other } = linkThroughBridge('cv.md');
    write(link, 'edited\n');
    assert.equal(readFileSync(other, 'utf8'), 'another file\n', 'the file that was not opened is untouched');
    assert.equal(readFileSync(opened, 'utf8'), 'edited\n');
    assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link stays a link');
  });

  test(`${name} creates nothing when the link leads to a folder that is not there`, { skip }, () => {
    const root = mkdtempSync(join(base, 'nowhere-'));
    symlinkSync('store/cv.md', join(root, 'cv.md'));
    assert.throws(() => write(join(root, 'cv.md'), 'lost\n'), { code: 'ENOENT' });
    assert.deepEqual(readdirSync(root), ['cv.md']);
  });
}

test('replaceUserFile creates the file of a link that has none yet', { skip }, () => {
  const { link, opened, other } = linkThroughBridge('digest.md');
  rmSync(opened);
  replaceUserFile(link, 'first\n');
  assert.equal(readFileSync(opened, 'utf8'), 'first\n');
  assert.equal(readFileSync(other, 'utf8'), 'another file\n');
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link stays a link');
});

test('a scan and a capture create nothing through a link that has no file', { skip }, () => {
  for (const write of [atomicWriteFile, atomicWrite]) {
    const { link, opened, other } = linkThroughBridge('pipeline.md');
    rmSync(opened);
    assert.throws(() => write(link, 'first\n'), { code: 'ENOENT' });
    assert.equal(existsSync(opened), false);
    assert.equal(readFileSync(other, 'utf8'), 'another file\n');
  }
});

const skipSlash = process.platform === 'win32' && 'Windows drops the slash at the end of the link';
test('a link to a missing folder creates no file of that name', { skip: skip || skipSlash }, () => {
  const root = mkdtempSync(join(base, 'slash-'));
  symlinkSync('store/', join(root, 'cv.md'));
  for (const [name, write] of Object.entries(WRITERS)) assert.throws(() => write(join(root, 'cv.md'), 'lost\n'), { code: 'ENOENT' }, name);
  assert.deepEqual(readdirSync(root), ['cv.md']);
  assert.equal(userFileWriteTarget(join(root, 'cv.md')), join(root, 'store'), 'a lock can still be named');
});

// Windows opens store/cv.md here, because it drops `missing/..` as text.
for (const [step, code] of [['missing', 'ENOENT'], ['notes.txt', 'ENOTDIR']]) {
  test(`a link through ${step}/.. opens nothing, so nothing is replaced`, { skip: skip || skipOnWindows }, () => {
    const root = mkdtempSync(join(base, 'no-folder-'));
    mkdirSync(join(root, 'store'));
    writeFileSync(join(root, 'notes.txt'), 'a file, not a folder\n');
    writeFileSync(join(root, 'store', 'cv.md'), 'another file\n');
    symlinkSync(`${step}/../store/cv.md`, join(root, 'cv.md'));
    assert.throws(() => readFileSync(join(root, 'cv.md')), { code });
    for (const [name, write] of Object.entries(WRITERS)) {
      assert.throws(() => write(join(root, 'cv.md'), 'edited\n'), { code }, name);
      assert.equal(readFileSync(join(root, 'store', 'cv.md'), 'utf8'), 'another file\n', name);
    }
  });
}

test('replaceUserFile saves to the file that a path with .. in it opens', { skip }, () => {
  const { root, opened, other } = linkThroughBridge('cv.md');
  const path = `${root}/bridge/../data/cv.md`;
  assert.equal(readFileSync(path, 'utf8'), 'opened\n');
  replaceUserFile(path, 'edited\n');
  assert.equal(readFileSync(opened, 'utf8'), 'edited\n');
  assert.equal(readFileSync(other, 'utf8'), 'another file\n');
});

test('followup-seed and add-entry lock the file that the link opens', { skip }, () => {
  const { link, opened } = linkThroughBridge('follow-ups.md');
  assert.equal(userFileWriteTarget(link), opened);
  assert.equal(followupsLockKey(link), followupsLockKey(opened));
});

test('followup-seed keeps one lock when the folder of the file is made under it', () => {
  const root = mkdtempSync(join(base, 'new-folder-'));
  const path = join(root, 'data', 'follow-ups.md');
  const before = followupsLockKey(path);
  mkdirSync(join(root, 'data'));
  assert.equal(followupsLockKey(path), before);
});

test('links that point at each other are an error', { skip }, () => {
  const root = mkdtempSync(join(base, 'loop-'));
  symlinkSync('b.md', join(root, 'a.md'));
  symlinkSync('a.md', join(root, 'b.md'));
  for (const write of Object.values(WRITERS)) assert.throws(() => write(join(root, 'a.md'), 'x\n'));
  assert.deepEqual(readdirSync(root), ['a.md', 'b.md']);
});

test('agent-inbox.mjs ticks the request in the inbox that the link opens', { skip }, () => {
  const { link, opened, other } = linkThroughBridge('agent-inbox.md', '# Agent Inbox\n\n- [ ] scan the boards\n');
  execFileSync(NODE, [join(ROOT, 'agent-inbox.mjs'), 'resolve', '1', '--result', 'two new'], {
    encoding: 'utf8', timeout: 30_000, env: { ...process.env, CAREER_OPS_INBOX: link },
  });
  assert.equal(readFileSync(opened, 'utf8'), '# Agent Inbox\n\n- [x] scan the boards → result: two new\n');
  assert.equal(readFileSync(other, 'utf8'), 'another file\n');
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link stays a link');
});

test('inbox-skip.mjs ticks the row in the pipeline that the link opens', { skip }, async () => {
  const url = 'https://jobs.example.com/acme/1';
  const row = `${url} | Acme | Platform Engineer`;
  const { link, opened, other } = linkThroughBridge('pipeline.md', `## Pending\n\n- [ ] ${row}\n`);
  const result = await setInboxSkip(link, url, true);
  assert.deepEqual([result.ok, result.matched, result.changed], [true, 1, 1]);
  assert.equal(readFileSync(opened, 'utf8'), `## Pending\n\n- [x] ${row}\n`);
  await setInboxSkip(link, url, false);
  assert.equal(readFileSync(opened, 'utf8'), `## Pending\n\n- [ ] ${row}\n`, 'undo restores the same file');
  assert.equal(readFileSync(other, 'utf8'), 'another file\n');
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link stays a link');
});
