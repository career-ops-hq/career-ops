// Two writers that open pipeline.md through a symlink to the file must take
// the same lock. Separate lock directories let both write, and one offer is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, realpathSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { acquirePipelineLock, lockDirFor, withPipelineLock, LockTimeoutError } from '../pipeline-lock.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A file symlink needs SeCreateSymbolicLinkPrivilege on Windows, which a
// non-elevated account without Developer Mode lacks, and a junction cannot
// point at a file. Where symlinkSync throws EPERM every case below needs one,
// so each skips with that reason instead of failing.
const canSymlinkFiles = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-symlink-probe-'));
  try {
    writeFileSync(join(dir, 'target.md'), '');
    symlinkSync(join(dir, 'target.md'), join(dir, 'link.md'));
    return true;
  } catch (err) {
    if (err.code === 'EPERM') return false;
    throw err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
const skip = !canSymlinkFiles && 'needs a file symlink, which this account cannot create (EPERM)';

test('a symlink to the file shares the pipeline lock with the real path', { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'pipeline-symlink-'));
  const real = join(root, 'pipeline.md');
  const link = join(root, 'alias.md');
  try {
    writeFileSync(real, '# Pipeline\n');
    symlinkSync(real, link);
    assert.equal(lockDirFor(link), lockDirFor(real));

    const held = await acquirePipelineLock(link, { timeoutMs: 200, retryMs: 20 });
    try {
      await assert.rejects(
        () => acquirePipelineLock(real, { timeoutMs: 200, retryMs: 20 }),
        (err) => err instanceof LockTimeoutError,
      );
    } finally {
      held.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a chain of 16 symlinks resolves and a longer chain throws', { skip }, () => {
  const root = mkdtempSync(join(tmpdir(), 'pipeline-symlink-chain-'));
  const real = join(root, 'pipeline.md');
  try {
    let prev = 'pipeline.md';
    for (let i = 1; i <= 16; i++) {
      const name = `link-${i}.md`;
      symlinkSync(prev, join(root, name));
      prev = name;
    }
    const sixteen = join(root, 'link-16.md');
    assert.equal(lockDirFor(sixteen), lockDirFor(real));
    const seventeen = join(root, 'link-17.md');
    symlinkSync('link-16.md', seventeen);
    assert.throws(() => lockDirFor(seventeen), /more than 16 symbolic links/);
    writeFileSync(real, '# Pipeline\n');
    assert.equal(lockDirFor(sixteen), lockDirFor(real));
    assert.equal(lockDirFor(seventeen), lockDirFor(real));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a dangling symlink keeps one lock after the target file is created', { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'pipeline-symlink-dangling-'));
  const real = join(root, 'pipeline.md');
  const link = join(root, 'alias.md');
  try {
    symlinkSync('pipeline.md', link);
    const before = lockDirFor(link);
    const held = await acquirePipelineLock(link, { timeoutMs: 200, retryMs: 20 });
    try {
      writeFileSync(real, '# Pipeline\n');
      assert.equal(lockDirFor(link), before);
      assert.equal(lockDirFor(link), lockDirFor(real));
      assert.equal(before.endsWith('pipeline.md.lock'), true);
      assert.equal(before.endsWith('alias.md.lock'), false);
      await assert.rejects(
        () => acquirePipelineLock(link, { timeoutMs: 200, retryMs: 20 }),
        (err) => err instanceof LockTimeoutError,
      );
    } finally {
      held.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('two writers, one through a file symlink, both keep their offer', { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'pipeline-symlink-append-'));
  const real = join(root, 'pipeline.md');
  const link = join(root, 'alias.md');
  try {
    writeFileSync(real, '# Pipeline\n');
    symlinkSync(real, link);
    const appendOffer = async (pipelinePath, offer) => {
      await withPipelineLock(pipelinePath, async () => {
        const cur = readFileSync(pipelinePath, 'utf8');
        await sleep(40);
        writeFileSync(pipelinePath, `${cur}${offer}\n`);
      });
    };
    const offers = Array.from({ length: 8 }, (_, i) => `pipeline-offer-${i}`);
    await Promise.all(offers.map((offer, i) => appendOffer(i % 2 === 0 ? real : link, offer)));
    const text = readFileSync(real, 'utf8');
    for (const offer of offers) assert.match(text, new RegExp(offer));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a dangling link inside a linked folder keeps one lock after its file is created', { skip }, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pipeline-symlink-inside-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'physical', 'inner'), { recursive: true });
  symlinkSync(join(root, 'physical', 'inner'), join(root, 'bridge'), 'junction');
  symlinkSync(join('..', 'pipeline.md'), join(root, 'physical', 'inner', 'alias.md'));
  const path = join(root, 'bridge', 'alias.md');
  const real = join(root, 'physical', 'pipeline.md');
  assert.equal(lockDirFor(path), `${real}.lock`);
  writeFileSync(real, '# Pipeline\n');
  assert.equal(lockDirFor(path), `${real}.lock`);
});

test('links that point at each other are an error, not a missing file', { skip }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pipeline-symlink-loop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync('b.md', join(root, 'a.md'));
  symlinkSync('a.md', join(root, 'b.md'));
  assert.throws(() => lockDirFor(join(root, 'a.md')), { code: 'ELOOP' });
});

// `bridge` links to physical/inner, so bridge/.. is physical. Dropping the `..`
// as text gives the folder beside the link instead, where no file is opened.
// Windows does drop it as text when it opens a path, so it has no such case.
const skipDotDot = process.platform === 'win32' ? 'Windows resolves .. as text when it opens a path' : skip;

function linkedParent(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pipeline-symlink-dotdot-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['ws', 'physical/inner', 'physical/data', 'data']) mkdirSync(join(root, dir), { recursive: true });
  symlinkSync('physical/inner', join(root, 'bridge'));
  symlinkSync('../bridge/../data/pipeline.md', join(root, 'ws', 'pipeline.md'));
  return { root, real: join(root, 'physical', 'data', 'pipeline.md') };
}

test('a .. after a linked folder locks the file that is opened, before and after it exists', { skip: skipDotDot }, (t) => {
  const { root, real } = linkedParent(t);
  const spellings = [
    join(root, 'ws', 'pipeline.md'), // the .. is in the link
    `${root}/bridge/../data/pipeline.md`, // the .. is in the path itself
  ];
  for (const path of spellings) assert.equal(lockDirFor(path), `${real}.lock`);
  for (const path of spellings) writeFileSync(path, '# Pipeline\n');
  assert.equal(readFileSync(real, 'utf8'), '# Pipeline\n', 'both spellings open this file');
  for (const path of spellings) assert.equal(lockDirFor(path), `${real}.lock`);
});

test('a .. after a linked folder keeps one lock when the folder of the file is new', { skip: skipDotDot }, (t) => {
  const { root } = linkedParent(t);
  const path = `${root}/bridge/../new/deep/pipeline.md`;
  const before = lockDirFor(path);
  assert.equal(before, join(root, 'physical', 'new', 'deep', 'pipeline.md.lock'));
  mkdirSync(join(root, 'physical', 'new', 'deep'), { recursive: true });
  assert.equal(lockDirFor(path), before);
});

test('a missing folder before a .. keeps one lock when a writer creates it', { skip: skipDotDot }, async (t) => {
  const { root, real } = linkedParent(t);
  const path = `${root}/missing/../bridge/../data/pipeline.md`;
  const held = await acquirePipelineLock(path, { timeoutMs: 200, retryMs: 20 });
  try {
    mkdirSync(dirname(path), { recursive: true }); // what appendToScanHistory does under its lock
    assert.equal(existsSync(join(root, 'missing')), true, 'mkdir creates the folder the .. leaves again');
    for (const spelling of [path, real]) {
      await assert.rejects(
        () => acquirePipelineLock(spelling, { timeoutMs: 200, retryMs: 20 }),
        (err) => err instanceof LockTimeoutError,
      );
    }
  } finally {
    held.release();
  }
});

test('a linked folder that points nowhere is an error, and nothing is created', { skip }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pipeline-symlink-nowhere-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'a', 'work'), { recursive: true });
  symlinkSync(join(root, 'a', 'store'), join(root, 'a', 'work', 'link'), 'junction');
  const paths = [join(root, 'a', 'work', 'link', 'pipeline.md')];
  // Named from the text, this lock would sit in a/store. Creating that folder
  // makes the link work, and the path then opens another file than the locked one.
  if (!skipDotDot) paths.push(`${root}/a/work/link/../../store/pipeline.md`);
  for (const path of paths) {
    await assert.rejects(() => acquirePipelineLock(path, { timeoutMs: 200, retryMs: 20 }), { code: 'ENOENT' });
  }
  assert.deepEqual(readdirSync(root), ['a']);
  assert.deepEqual(readdirSync(join(root, 'a')), ['work']);
});

test('a relative path resolves from the working directory', { skip: skipDotDot }, (t) => {
  const { root, real } = linkedParent(t);
  const cwd = process.cwd();
  process.chdir(join(root, 'ws'));
  try {
    for (const path of ['pipeline.md', '../bridge/../data/pipeline.md', '../physical/data/pipeline.md']) {
      assert.equal(lockDirFor(path), `${real}.lock`);
    }
  } finally {
    process.chdir(cwd);
  }
});

test('a writer through such a link waits for one on the real path', { skip: skipDotDot }, async (t) => {
  const { root, real } = linkedParent(t);
  writeFileSync(real, '# Pipeline\n');
  const held = await acquirePipelineLock(real, { timeoutMs: 200, retryMs: 20 });
  try {
    await assert.rejects(
      () => acquirePipelineLock(join(root, 'ws', 'pipeline.md'), { timeoutMs: 200, retryMs: 20 }),
      (err) => err instanceof LockTimeoutError,
    );
  } finally {
    held.release();
  }
});
