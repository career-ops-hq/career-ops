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

test('a bare "." resolves to the working directory, like ./ does', () => {
  // The carve-out matches a bare "." as well as "./": both name a directory,
  // not a file inside the data root, so joining them to the cwd is the intent.
  assert.equal(resolveUserPath('.', ROOT_DIR), CWD);
});