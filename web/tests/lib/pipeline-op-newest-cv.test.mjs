import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { newestGeneratedCv } from "../../src/lib/core/pipeline-op.mjs";

test("newestGeneratedCv picks the newest regular file and skips folders and dead links", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "cv-old.html"), "x");
  fs.utimesSync(path.join(dir, "cv-old.html"), 1000, 1000);
  fs.mkdirSync(path.join(dir, "cv-folder.html"));
  try {
    fs.symlinkSync(path.join(dir, "gone"), path.join(dir, "cv-dead.html"));
  } catch (err) {
    if (err.code !== "EPERM") throw err;
  }
  assert.equal(newestGeneratedCv(dir), path.join(dir, "cv-old.html"));
});

test("newestGeneratedCv returns null for a missing folder and throws other errors", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(newestGeneratedCv(path.join(dir, "absent")), null);
  fs.writeFileSync(path.join(dir, "file"), "x");
  assert.throws(() => newestGeneratedCv(path.join(dir, "file")), { code: "ENOTDIR" });
});

test("newestGeneratedCv finds a report-numbered CV and one in an application bundle", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (rel, at) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
    fs.utimesSync(file, at, at);
    return file;
  };
  write("cv-old.html", 1000);
  write("024-acme-cover-jane-doe-2026-01-31.html", 9000);
  const numbered = write("024-acme-cv-jane-doe-2026-01-31.html", 2000);
  assert.equal(newestGeneratedCv(dir), numbered);
  const bundled = write("024-acme-engineer/cv/tailored/v002/cv.html", 3000);
  write("024-acme-engineer/cv/source/original.html", 9000);
  assert.equal(newestGeneratedCv(dir), bundled);
});

test("newestGeneratedCv skips a link that leaves the folder", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "output");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root, "private.html"), "x");
  try {
    fs.symlinkSync(path.join(root, "private.html"), path.join(dir, "cv-link.html"));
  } catch (err) {
    if (err.code === "EPERM") return t.skip("no symlink permission");
    throw err;
  }
  assert.equal(newestGeneratedCv(dir), null);
});

test("newestGeneratedCv does not read a linked folder outside the output folder", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); });
  const dir = path.join(root, "output");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "cv", "tailored"), { recursive: true });
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "cv-valid.html"), "x");
  try {
    fs.symlinkSync(outside, path.join(dir, "linked"));
  } catch (err) {
    if (err.code === "EPERM") return t.skip("no symlink permission");
    throw err;
  }
  const read = fs.readdirSync;
  t.mock.method(fs, "readdirSync", (target, ...rest) => {
    if (String(target).includes("linked") || String(target).includes("outside")) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    return read(target, ...rest);
  });
  assert.equal(newestGeneratedCv(dir), path.join(dir, "cv-valid.html"));
});

test("newestGeneratedCv skips a CV deleted while it looks", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => { t.mock.restoreAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, "cv-gone.html"), "x");
  fs.writeFileSync(path.join(dir, "cv-kept.html"), "x");
  const stat = fs.statSync;
  t.mock.method(fs, "statSync", (target, ...rest) => {
    if (String(target).endsWith("cv-gone.html")) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
    return stat(target, ...rest);
  });
  assert.equal(newestGeneratedCv(dir), path.join(dir, "cv-kept.html"));
});

test("newestGeneratedCv skips an outside link it may not resolve, and reports an inside one", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-"));
  t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); });
  const dir = path.join(root, "output");
  fs.mkdirSync(path.join(root, "outside"));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "cv-valid.html"), "x");
  try {
    fs.symlinkSync(path.join(root, "outside"), path.join(dir, "linked"));
    fs.symlinkSync(path.join(root, "outside", "cv.html"), path.join(dir, "cv-link.html"));
  } catch (err) {
    if (err.code === "EPERM") return t.skip("no symlink permission");
    throw err;
  }
  let denied = /linked|cv-link/;
  const real = fs.realpathSync;
  t.mock.method(fs, "realpathSync", (target, ...rest) => {
    if (denied.test(String(target))) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    return real(target, ...rest);
  });
  assert.equal(newestGeneratedCv(dir), path.join(dir, "cv-valid.html"));
  denied = /cv-valid/;
  assert.throws(() => newestGeneratedCv(dir), { code: "EACCES" });
});
