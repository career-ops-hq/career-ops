// Run:  node --test tests/lib/data-root-read.test.mjs
//
// One rule for the CV Studio's four data-root reads: check the open handle, not
// the path, so a FIFO, a directory or a file swapped after the check is not read.
// A symlink is the one place the callers differ, and both modes are pinned here:
// strict, where a jds/ capture is never read through a link, and the studio's,
// where a linked cv.md is read because every other reader in core reads it too.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readDataRootFile } from "../../../src/lib/cv-studio/data-root-read.mjs";

function sandbox(t, prefix = "data-root-read-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Create a link, or skip the case where the account cannot make one. */
function linkOrSkip(t, target, at) {
  try {
    fs.symlinkSync(target, at);
    return true;
  } catch (err) {
    if (err.code === "EPERM" || err.code === "EACCES") {
      t.skip("this account cannot create a symlink (Windows without Developer Mode)");
      return false;
    }
    throw err;
  }
}

test("reads a regular file", (t) => {
  const dir = sandbox(t);
  const file = path.join(dir, "cv.md");
  fs.writeFileSync(file, "# Jane Doe\n");
  assert.deepEqual(readDataRootFile(file), { status: "ok", text: "# Jane Doe\n" });
});

test("reports a missing file as missing", (t) => {
  const dir = sandbox(t);
  assert.deepEqual(readDataRootFile(path.join(dir, "absent.md")), { status: "missing" });
});

test("refuses a directory", (t) => {
  const dir = sandbox(t);
  fs.mkdirSync(path.join(dir, "sub"));
  assert.deepEqual(readDataRootFile(path.join(dir, "sub")), { status: "not-file" });
});

test("strict mode refuses a link, even one pointing at a readable file", (t) => {
  const dir = sandbox(t);
  const target = path.join(dir, "cv.md");
  const link = path.join(dir, "capture.md");
  fs.writeFileSync(target, "# Jane Doe\n");
  if (!linkOrSkip(t, target, link)) return;
  assert.deepEqual(readDataRootFile(link), { status: "link" });
});

test("refuseLinks: false reads through a link", (t) => {
  const dir = sandbox(t);
  const target = path.join(dir, "synced", "cv.md");
  fs.mkdirSync(path.join(dir, "synced"));
  fs.writeFileSync(target, "# Jane Doe\n");
  const link = path.join(dir, "cv.md");
  if (!linkOrSkip(t, target, link)) return;
  assert.deepEqual(readDataRootFile(link, { refuseLinks: false }), { status: "ok", text: "# Jane Doe\n" });
});

test("refuseLinks: false follows a link that leaves the folder", (t) => {
  // Stated as a test so the tradeoff is visible: the data root is the user's own
  // directory, and every other cv.md reader in core resolves the link as well.
  const dir = sandbox(t);
  const outside = sandbox(t, "data-root-read-outside-");
  const target = path.join(outside, "cv.md");
  fs.writeFileSync(target, "# Jane Doe\n");
  const link = path.join(dir, "cv.md");
  if (!linkOrSkip(t, target, link)) return;
  assert.deepEqual(readDataRootFile(link, { refuseLinks: false }), { status: "ok", text: "# Jane Doe\n" });
});

test("a link that points at itself is a refusal, not a missing file", (t) => {
  const dir = sandbox(t);
  const loop = path.join(dir, "cv.md");
  if (!linkOrSkip(t, loop, loop)) return;
  assert.deepEqual(readDataRootFile(loop, { refuseLinks: false }), { status: "link" });
  assert.deepEqual(readDataRootFile(loop), { status: "link" });
});

test("a dangling link is a missing file", (t) => {
  const dir = sandbox(t);
  const link = path.join(dir, "cv.md");
  if (!linkOrSkip(t, path.join(dir, "gone.md"), link)) return;
  assert.deepEqual(readDataRootFile(link, { refuseLinks: false }), { status: "missing" });
});

test("a caller's accept predicate can refuse by size, with the real stat", (t) => {
  const dir = sandbox(t);
  const file = path.join(dir, "capture.txt");
  const body = "x".repeat(64);
  fs.writeFileSync(file, body);

  const seen = [];
  const refused = readDataRootFile(file, { accept: (stat) => { seen.push(stat.size); return false; } });
  assert.deepEqual(refused, { status: "refused" });
  assert.deepEqual(seen, [64], "accept is called with the size from fstat, not a path stat");
  assert.deepEqual(readDataRootFile(file, { accept: (stat) => stat.size <= 64 }), { status: "ok", text: body });
});

test("a name that is a directory after the swap is not-file, not a read", (t) => {
  const dir = sandbox(t);
  const file = path.join(dir, "cv.md");
  fs.writeFileSync(file, "# Jane Doe\n");
  // The interesting half of the fstat: the open succeeds, and the handle says
  // directory. A path stat taken before the open could have said file.
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.deepEqual(readDataRootFile(file), { status: "not-file" });
});