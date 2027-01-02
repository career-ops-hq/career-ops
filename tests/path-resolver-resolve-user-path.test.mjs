// tests/path-resolver-resolve-user-path.test.mjs — pin which of the two roots a
// path argument resolves against.
//
// resolveUserPath is the one function that decides it for the scripts that take
// a path on the command line (employers-gap, keyword-match, posting-guard,
// verify-all). The rule it implements: a bare relative path means the DATA ROOT
// even when the file is not there — a checkout copy left over from before the
// user layer moved must not be scored in its place (path-resolver.mjs:388-395) —
// while an absolute path, or one that starts with ./ or ../, means the working
// directory on purpose.
//
// Run:  node --test tests/path-resolver-resolve-user-path.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute, join, resolve } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { resolveUserPath } = await import(pathToFileURL(join(ROOT, 'path-resolver.mjs')).href);

const ROOT_DIR = join(ROOT, 'data');
const CWD = process.cwd();

test('an absolute argument is returned untouched', () => {
  const abs = resolve(ROOT, 'reports', '001-acme.md');
  assert.ok(isAbsolute(abs));
  assert.equal(resolveUserPath(abs, ROOT_DIR), abs);
});

test('a bare relative path resolves under the data root', () => {
  assert.equal(resolveUserPath('reports/001-acme.md', ROOT_DIR), join(ROOT_DIR, 'reports', '001-acme.md'));
});

test('a bare relative path does NOT fall back to the working directory', () => {
  const out = resolveUserPath('reports/001-acme.md', ROOT_DIR);
  const fromCwd = join(CWD, 'reports', '001-acme.md');
  assert.equal(out, join(ROOT_DIR, 'reports', '001-acme.md'));
  if (ROOT_DIR !== CWD) assert.notEqual(out, fromCwd);
});

test('a bare relative path names the data root even when the file is absent', () => {
  const missing = 'reports/does-not-exist-anywhere.md';
  assert.equal(resolveUserPath(missing, ROOT_DIR), join(ROOT_DIR, missing));
});

test('./ and ../ arguments name the working directory', () => {
  assert.equal(resolveUserPath('./cv.md', ROOT_DIR), join(CWD, 'cv.md'));
  assert.equal(resolveUserPath('../cv.md', ROOT_DIR), join(CWD, '..', 'cv.md'));
  assert.equal(resolveUserPath('..', ROOT_DIR), join(CWD, '..'));
});

test('the ./ and ../ carve-out accepts a Windows separator too', () => {
  // The regex is written for both separators because a tracker path can arrive
  // either way; join() then keeps the argument as given.
  assert.equal(resolveUserPath('..\\cv.md', ROOT_DIR), join(CWD, '..\\cv.md'));
});

test('with no data root every path falls back to the working directory', () => {
  assert.equal(resolveUserPath('reports/001-acme.md', ''), join(CWD, 'reports', '001-acme.md'));
  assert.equal(resolveUserPath('reports/001-acme.md', undefined), join(CWD, 'reports', '001-acme.md'));
});

test('a bare relative path under a symlinked root directory resolves inside the real root', (t) => {
  // data/reports (or data/output) can be a junction/symlink to a folder
  // elsewhere — a split-root layout where user files live outside the data
  // root by design. resolveUserPath's containment must canonicalize the
  // DIRECTORY LINK ITSELF, not just lexical ./ ../ segments: joining the
  // root to a linked dir and lexically checking containment would keep the
  // link path, and every later realpath comparison against the data root
  // then disagrees about where the file lives.
  const scratch = mkdtempSync(join(ROOT_DIR, '..', 'path-resolver-symlink-test-'));
  const realRoot = join(scratch, 'real-root');
  const outside = join(scratch, 'outside');
  mkdirSync(join(realRoot, 'reports'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  try {
    const linkedReports = join(realRoot, 'reports');
    rmSync(linkedReports, { recursive: true, force: true });
    const type = process.platform === 'win32' ? 'junction' : undefined;
    try {
      symlinkSync(outside, linkedReports, type);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') {
        t.skip('symlink/junction creation requires privileges on this host');
        return;
      }
      throw err;
    }
    const out = resolveUserPath('reports/001-acme.md', realRoot);
    // The returned path must name the file THROUGH the canonical directory:
    // never the lexical join through the link, which downstream containment
    // checks (realpath against the data root) would reject or misread.
    assert.notEqual(out, join(realRoot, 'reports', '001-acme.md'));
    assert.ok(
      out.startsWith(outside) || out.includes('outside'),
      `expected the resolved path to go through the link target, got ${out}`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('a bare "." resolves to the working directory, like ./ does', () => {
  // The carve-out matches a bare "." as well as "./": both name a directory,
  // not a file inside the data root, so joining them to the cwd is the intent.
  assert.equal(resolveUserPath('.', ROOT_DIR), CWD);
});