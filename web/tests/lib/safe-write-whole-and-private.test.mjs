// A save in the web app writes copies of private files. When a write fails
// halfway (a full disk), what it wrote must not stay behind under a name that
// looks finished, and no copy may be readable by more people than the original.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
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

test("answers cut off by a full disk do not stay in the temp folder", async (t) => {
  const { temp, report, save } = answersFixture(t);
  const before = fs.readFileSync(report, "utf8");
  const error = fillDisk(t, /co-answers-/);
  await assert.rejects(save(), (e) => e === error);
  assert.deepEqual(fs.readdirSync(temp), []);
  assert.equal(fs.readFileSync(report, "utf8"), before);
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

test("the answers in the temp folder are readable by their owner only", posix, async (t) => {
  umask(t, 0o022);
  const { temp, save } = answersFixture(t);
  const modes = [];
  const unlink = t.mock.method(fs, "unlinkSync", (target) => {
    modes.push(modeOf(target));
    fs.rmSync(target);
  });
  assert.equal((await save()).status, 200);
  unlink.mock.restore();
  assert.deepEqual(modes, [0o600]);
  assert.deepEqual(fs.readdirSync(temp), []);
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
