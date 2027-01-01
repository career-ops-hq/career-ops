// A save in the web app writes copies of private files. When a write fails
// halfway (a full disk), what it wrote must not stay behind under a name that
// looks finished, and no copy may be readable by more people than the original.
import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: "data:text/javascript,export const NextResponse = Response;", shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { atomicWrite, atomicWriteWithBackup } = await import("../../src/lib/core/safe-write.ts");
const { POST: saveRun } = await import("../../src/app/api/runs/save/route.ts");
const { POST: saveAnswers } = await import("../../src/app/api/answers/route.ts");

const CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const NOW = Date.parse("2026-01-02T03:04:05.678Z");
const BACKUP = "cv.md.bak-2026-01-02T03-04-05-678Z";
const ORIGINAL = "# Fixture Person\n\nOriginal text.\n";

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "co-whole-private-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setEnv(t, values) {
  const before = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith("CAREER_OPS_")) delete process.env[key];
  Object.assign(process.env, values);
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  });
}

/** Files whose name matches get the first half of their content, then ENOSPC. */
function fillDisk(t, matches) {
  const write = fs.writeFileSync;
  const error = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  t.mock.method(fs, "writeFileSync", (target, data, options) => {
    if (typeof target !== "string" || !matches.test(path.basename(target))) return write(target, data, options);
    write(target, data.slice(0, Math.floor(data.length / 2)), options);
    throw error;
  });
  return error;
}

function cvFixture(t) {
  const dir = scratch(t);
  const file = path.join(dir, "cv.md");
  fs.writeFileSync(file, ORIGINAL);
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  return { dir, file };
}

test("a backup cut off by a full disk leaves nothing behind", (t) => {
  const { dir, file } = cvFixture(t);
  const error = fillDisk(t, /cv\.md\.bak-/);
  assert.throws(() => atomicWriteWithBackup(file, "REPLACED"), (e) => e === error);
  assert.deepEqual(fs.readdirSync(dir), ["cv.md"]);
  assert.equal(fs.readFileSync(file, "utf8"), ORIGINAL);
});

test("a cut-off copy that cannot be removed is not named like a backup", (t) => {
  const { dir, file } = cvFixture(t);
  const error = fillDisk(t, /cv\.md\.bak-/);
  const rm = t.mock.method(fs, "rmSync", () => {
    throw Object.assign(new Error("EPERM"), { code: "EPERM" });
  });
  assert.throws(() => atomicWriteWithBackup(file, "REPLACED"), (e) => e === error);
  rm.mock.restore();
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith("cv.md")), ["cv.md"]);
  assert.equal(fs.readFileSync(file, "utf8"), ORIGINAL);
});

test("a failed backup leaves an earlier backup alone, even one with the same name", (t) => {
  const { dir, file } = cvFixture(t);
  fs.writeFileSync(path.join(dir, BACKUP), "EARLIER BACKUP");
  fillDisk(t, /cv\.md\.bak-/);
  assert.throws(() => atomicWriteWithBackup(file, "REPLACED"), { code: "ENOSPC" });
  assert.deepEqual(fs.readdirSync(dir), ["cv.md", BACKUP]);
  assert.equal(fs.readFileSync(path.join(dir, BACKUP), "utf8"), "EARLIER BACKUP");
});

test("a file with a long name can still be backed up and saved", (t) => {
  const file = path.join(scratch(t), `${"a".repeat(170)}.md`);
  fs.writeFileSync(file, ORIGINAL);
  const backup = atomicWriteWithBackup(file, "REPLACED");
  assert.equal(fs.readFileSync(backup, "utf8"), ORIGINAL);
  assert.equal(fs.readFileSync(file, "utf8"), "REPLACED");
});

/** A saved run note, and the request that saves it again. */
async function runNoteFixture(t) {
  const root = scratch(t);
  setEnv(t, { CAREER_OPS_ROOT: root });
  const save = (output) => saveRun(new Request("http://fixture.invalid/api/runs/save", { method: "POST", body: JSON.stringify({ id: "fixture", output }) }));
  const dir = path.join(root, ".career-ops-web", "runs");
  assert.equal((await save("First output.")).status, 200);
  const file = path.join(dir, "fixture.md");
  return { root, dir, file, save, note: fs.readFileSync(file, "utf8") };
}

test("a run note cut off by a full disk leaves the earlier note whole", async (t) => {
  const { dir, file, save, note } = await runNoteFixture(t);
  fillDisk(t, /fixture\.md/);
  assert.equal((await save("Second output.")).status, 500);
  assert.deepEqual(fs.readdirSync(dir), ["fixture.md"]);
  assert.equal(fs.readFileSync(file, "utf8"), note);
});

/** A report to save answers on, and the request that saves them. */
function answersFixture(t) {
  const root = scratch(t);
  const temp = path.join(root, "temp");
  fs.mkdirSync(temp);
  fs.mkdirSync(path.join(root, "reports"));
  const report = path.join(root, "reports", "007-fixture-labs-2026-01-02.md");
  fs.writeFileSync(report, "# Evaluation: Fixture Labs — Engineer\n\n## Notes\n\nText.\n");
  setEnv(t, { CAREER_OPS_ROOT: root, CAREER_OPS_CODE_ROOT: CODE_ROOT, TMPDIR: temp, TEMP: temp, TMP: temp });
  const body = JSON.stringify({ n: "7", questions: [{ question: "Why us?", answer: "A private answer." }] });
  return { temp, report, save: () => saveAnswers(new Request("http://fixture.invalid/api/answers", { method: "POST", body })) };
}

/** Calls `instead` for every program start, with the real start to run or leave out. */
function replaceExecFile(t, instead) {
  const real = childProcess.execFile;
  t.mock.method(childProcess, "execFile", (...args) => instead(() => real(...args)));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("saving answers puts no copy of them in the temp folder", async (t) => {
  const { temp, report, save } = answersFixture(t);
  const whileSaving = [];
  replaceExecFile(t, (run) => {
    whileSaving.push(fs.readdirSync(temp));
    return run();
  });
  assert.equal((await save()).status, 200);
  assert.deepEqual(whileSaving, [[]], "a server that stops during the save would leave this behind");
  assert.match(fs.readFileSync(report, "utf8"), /A private answer\./);
});

test("answers are not saved, and leave no copy, when the save script cannot be started", async (t) => {
  const { temp, report, save } = answersFixture(t);
  const before = fs.readFileSync(report, "utf8");
  replaceExecFile(t, () => {
    throw Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" });
  });
  const res = await save();
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "could not save: spawn E2BIG" });
  assert.deepEqual(fs.readdirSync(temp), []);
  assert.equal(fs.readFileSync(report, "utf8"), before);
});

test("the reason is true when the Node serving the page is gone, as after an upgrade", async (t) => {
  const { temp, save } = answersFixture(t);
  const node = process.execPath;
  t.after(() => {
    process.execPath = node;
  });
  process.execPath = path.join(temp, "gone", "node");
  assert.deepEqual(await (await save()).json(), { error: "could not save: the save script could not be run, or was stopped" });
});

// Windows has no group or other permissions to keep.
const posix = { skip: process.platform === "win32" && "needs POSIX permissions" };
const modeOf = (file) => fs.statSync(file).mode & 0o777;

function umask(t, mask) {
  const before = process.umask(mask);
  t.after(() => process.umask(before));
}

for (const mode of [0o600, 0o640, 0o644]) {
  test(`a file set to ${mode.toString(8)} and its backup keep that on a save`, posix, (t) => {
    umask(t, 0o022);
    const { file } = cvFixture(t);
    fs.chmodSync(file, mode);
    const backup = atomicWriteWithBackup(file, "REPLACED");
    assert.equal(fs.readFileSync(file, "utf8"), "REPLACED");
    assert.equal(fs.readFileSync(backup, "utf8"), ORIGINAL);
    assert.deepEqual([modeOf(file), modeOf(backup)], [mode, mode]);
  });
}

test("saving a linked run note updates the file it points to", posix, async (t) => {
  const { root, file, save } = await runNoteFixture(t);
  const target = path.join(root, "kept-elsewhere.md");
  fs.renameSync(file, target);
  fs.symlinkSync(target, file);
  assert.equal((await save("Second output.")).status, 200);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.match(fs.readFileSync(target, "utf8"), /Second output\./);
});

const notRoot = { skip: posix.skip || (process.getuid() === 0 && "root can write to a read-only file") };
test("a run note that was made read-only is not replaced", notRoot, async (t) => {
  const { dir, file, save, note } = await runNoteFixture(t);
  fs.chmodSync(file, 0o444);
  assert.equal((await save("Second output.")).status, 500);
  assert.deepEqual(fs.readdirSync(dir), ["fixture.md"]);
  assert.equal(fs.readFileSync(file, "utf8"), note);
});

test("a save through a link to a private file opens neither copy to others", posix, (t) => {
  umask(t, 0o022);
  const { dir, file } = cvFixture(t);
  fs.chmodSync(file, 0o600);
  const link = path.join(dir, "linked.md");
  fs.symlinkSync(file, link);
  const backup = atomicWriteWithBackup(link, "REPLACED");
  assert.deepEqual([modeOf(link), modeOf(backup)], [0o600, 0o600]);
});

test("a new file gets the permissions any new file gets", posix, (t) => {
  umask(t, 0o027);
  const file = path.join(scratch(t), "new", "profile.yml");
  atomicWrite(file, "name: Fixture\n");
  assert.equal(modeOf(file), 0o640);
});

test("a save stops when the file's permissions cannot be read", (t) => {
  const { dir, file } = cvFixture(t);
  const stat = fs.statSync;
  const error = Object.assign(new Error("EIO: i/o error, stat"), { code: "EIO" });
  t.mock.method(fs, "statSync", (target, ...args) => {
    if (target === file) throw error;
    return stat(target, ...args);
  });
  assert.throws(() => atomicWrite(file, "REPLACED"), (e) => e === error);
  assert.throws(() => atomicWriteWithBackup(file, "REPLACED"), (e) => e === error);
  assert.deepEqual(fs.readdirSync(dir), ["cv.md"]);
  assert.equal(fs.readFileSync(file, "utf8"), ORIGINAL);
});
