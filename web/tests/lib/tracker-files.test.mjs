import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveTrackerPath as coreResolve } from "../../../path-resolver.mjs";
import { trackerLinkDirsFor as coreLinkDirs } from "../../../tracker-utils.mjs";
import { resolveTrackerPath, readTrackerFile, trackerLinkDirs } from "../../src/lib/core/tracker-files.mjs";

test("web tracker and ledger follow the core resolver across supported layouts", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-files-"));
  const prior = process.env.CAREER_OPS_TRACKER;
  const priorCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const codeRoot = path.resolve(import.meta.dirname, "../../..");
  try {
    process.env.CAREER_OPS_CODE_ROOT = codeRoot;
    delete process.env.CAREER_OPS_TRACKER;
    for (const directory of [root, path.join(root, "data"), path.join(root, "custom")]) {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "applications.md"), directory);
      fs.writeFileSync(path.join(directory, "status-log.tsv"), "ledger:" + directory);
    }
    const check = (directory) => {
      assert.equal(resolveTrackerPath(root), coreResolve(root));
      assert.deepEqual(trackerLinkDirs(root), coreLinkDirs(root));
      assert.equal(readTrackerFile(root), directory);
      assert.equal(readTrackerFile(root, "status-log.tsv"), "ledger:" + directory);
    };
    check(path.join(root, "data"));
    fs.unlinkSync(path.join(root, "data/applications.md"));
    check(root);
    process.env.CAREER_OPS_TRACKER = path.join(root, "custom/applications.md");
    check(path.join(root, "custom"));
    process.env.CAREER_OPS_TRACKER = path.relative(codeRoot, path.join(root, "custom/applications.md"));
    check(path.join(root, "custom"));
    // A FILE symlink needs a privilege a non-elevated Windows shell lacks, and
    // a junction only links directories, so this one leg has no stand-in there.
    // Skip it by name; any other error is still a failure.
    let linked = true;
    try {
      fs.symlinkSync(path.join(root, "custom/applications.md"), path.join(root, "linked.md"));
    } catch (e) {
      if (e?.code !== "EPERM" || e?.syscall !== "symlink") throw e;
      linked = false;
      t.diagnostic("symlinked-tracker leg skipped: no symlink privilege (EPERM)");
    }
    if (linked) {
      process.env.CAREER_OPS_TRACKER = path.join(root, "linked.md");
      check(path.join(root, "custom"));
      // Links resolve from the target's folder first, then the link's (#5374).
      assert.deepEqual(trackerLinkDirs(root), [fs.realpathSync(path.join(root, "custom")), path.resolve(root)]);
    }
    fs.unlinkSync(path.join(root, "custom/status-log.tsv"));
    assert.equal(readTrackerFile(root, "status-log.tsv"), null);
    fs.mkdirSync(path.join(root, "custom/status-log.tsv"));
    assert.throws(() => readTrackerFile(root, "status-log.tsv"), { code: "EISDIR" });
  } finally {
    if (prior === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prior;
    if (priorCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = priorCodeRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The link's text goes through a linked folder and up again. Dropping
// `bridge/..` as text names data/applications.md, which nothing opens. The page
// would then list one tracker while its buttons, which run the core scripts,
// change the other.
test("a tracker link through a linked folder is read from the file it opens", { skip: process.platform === "win32" && "Windows drops .. as text when it opens a link" }, () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tracker-files-folder-link-")));
  const prior = process.env.CAREER_OPS_TRACKER;
  try {
    delete process.env.CAREER_OPS_TRACKER;
    const root = path.join(base, "ws");
    for (const directory of ["ws/data", "physical/inner", "physical/data", "data"]) {
      fs.mkdirSync(path.join(base, directory), { recursive: true });
    }
    fs.symlinkSync("physical/inner", path.join(base, "bridge"));
    fs.symlinkSync("../../bridge/../data/applications.md", path.join(root, "data/applications.md"));
    fs.writeFileSync(path.join(base, "physical/data/applications.md"), "opened");
    fs.writeFileSync(path.join(base, "data/applications.md"), "other");
    assert.equal(readTrackerFile(root), "opened");
    assert.equal(resolveTrackerPath(root), coreResolve(root));
    assert.deepEqual(trackerLinkDirs(root), coreLinkDirs(root));
  } finally {
    if (prior === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prior;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// On a disk where Real and real are one folder, realpathSync() keeps the case
// that was typed. Report links are compared with the data root in that case, so
// a tracker path in the stored case put them outside the project.
test("the tracker path keeps the upper and lower case the data root was typed in", (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tracker-files-case-")));
  const prior = process.env.CAREER_OPS_TRACKER;
  try {
    delete process.env.CAREER_OPS_TRACKER;
    for (const directory of ["Real/data", "Real/private/data"]) {
      fs.mkdirSync(path.join(base, directory), { recursive: true });
    }
    const root = path.join(base, "real");
    if (!fs.existsSync(root)) return t.skip("this disk tells upper and lower case apart");
    fs.writeFileSync(path.join(base, "Real/private/data/applications.md"), "opened");
    try {
      fs.symlinkSync("../private/data/applications.md", path.join(base, "Real/data/applications.md"));
    } catch (e) {
      if (e?.code !== "EPERM" || e?.syscall !== "symlink") throw e;
      return t.skip("no symlink privilege (EPERM)");
    }
    assert.equal(resolveTrackerPath(root), path.join(root, "private/data/applications.md"));
    assert.equal(resolveTrackerPath(root), coreResolve(root));
    assert.deepEqual(trackerLinkDirs(root), [path.join(root, "private/data"), path.join(root, "data")]);
  } finally {
    if (prior === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prior;
    fs.rmSync(base, { recursive: true, force: true });
  }
});
