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
