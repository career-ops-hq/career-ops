// tests/tracker-write-keeps-file-mode.test.mjs — a write keeps the mode the
// file already had, so a tracker or contacts file narrowed to 600 stays private
// (#9726).
//
// Run:  node --test tests/tracker-write-keeps-file-mode.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, statSync, lstatSync, symlinkSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { writeFileAtomic } = await import(pathToFileURL(join(ROOT, 'tracker-utils.mjs')).href);

// Windows has no POSIX mode bits; chmod there only toggles the read-only flag.
const POSIX = process.platform !== 'win32';
const SKIP = POSIX ? false : 'POSIX file modes';

const modeOf = (path) => statSync(path).mode & 0o777;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-mode-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const mode of [0o600, 0o640, 0o664]) {
  test(`a file at ${mode.toString(8)} keeps that mode after a write`, { skip: SKIP }, (t) => {
    const dir = scratch(t);
    const file = join(dir, 'applications.md');
    writeFileSync(file, 'old row\n');
    chmodSync(file, mode);
    writeFileAtomic(file, 'new row\n');
    assert.equal(modeOf(file), mode);
    assert.equal(statSync(file).size, 'new row\n'.length);
  });
}

test('a mode the caller names still wins over the one the file had', { skip: SKIP }, (t) => {
  const dir = scratch(t);
  const file = join(dir, 'contacts.tsv');
  writeFileSync(file, 'old\n');
  chmodSync(file, 0o644);
  writeFileAtomic(file, 'new\n', { mode: 0o600 });
  assert.equal(modeOf(file), 0o600);
});

test('a new file is created under the umask, not forced private or open', { skip: SKIP }, (t) => {
  const dir = scratch(t);
  const file = join(dir, 'status-log.tsv');
  const before = process.umask();
  process.umask(0o022);
  t.after(() => process.umask(before));
  writeFileAtomic(file, 'row\n');
  assert.equal(modeOf(file), 0o644);
});

test('a symlinked target does not lend its referent mode to the replacement', { skip: SKIP }, (t) => {
  const dir = scratch(t);
  const referent = join(dir, 'shared-contacts.tsv');
  const link = join(dir, 'contacts.tsv');
  writeFileSync(referent, 'old\n');
  chmodSync(referent, 0o644);
  symlinkSync(referent, link);
  const before = process.umask();
  process.umask(0o077);
  t.after(() => process.umask(before));
  writeFileAtomic(link, 'new\n');
  // The rename replaces the link itself, so the referent keeps its own mode
  // and content, and the new regular file follows the umask.
  assert.equal(lstatSync(link).isSymbolicLink(), false);
  assert.equal(modeOf(link), 0o600);
  assert.equal(modeOf(referent), 0o644);
  assert.equal(readFileSync(referent, 'utf-8'), 'old\n');
});
