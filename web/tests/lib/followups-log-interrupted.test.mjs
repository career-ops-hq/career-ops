// POST /api/followups/log saves the whole follow-up or none of it. A disk that
// filled up partway left half a row in data/follow-ups.md, and logging the
// follow-up again put the full row under it. The half row counted as a follow-up
// of its own once it reached the contact.
//
// The route takes its own unfinished row back out, and nothing else: the
// assistant adds rows by hand without the lock, so one can land meanwhile. A
// linked log, its permissions and every byte already in it stay too.
//
// Run:  node --experimental-strip-types --test tests/lib/followups-log-interrupted.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";
import { parseFollowups } from "../../../followup-cadence.mjs";

const { POST } = await import("../../src/app/api/followups/log/route.ts");

const HEADER = "| num | appNum | date | company | role | channel | contact | notes |\n|---|---|---|---|---|---|---|---|\n";
const FIRST = "| 1 | 4 | 2026-11-20 | Example Corp | Engineer | Email | Sam | sent |\n";
const EXISTING = `# Follow-ups\n\n${HEADER}${FIRST}`;
const NEW_ROW = "| 7 | 2026-12-02 | Fixture Labs | Engineer | Email | Jo | asked about next steps |\n";

const logFollowup = () =>
  POST(new Request("http://fixture.invalid/api/followups/log", {
    method: "POST",
    body: JSON.stringify({
      appNum: 7, date: "2026-12-02", company: "Fixture Labs", role: "Engineer",
      channel: "Email", contact: "Jo", notes: "asked about next steps",
    }),
  }));

/** A data root of its own. The real lock comes from this checkout's seeder. */
function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "web-followups-interrupted-"));
  const root = path.join(folder, "workspace");
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  const env = {
    CAREER_OPS_CODE_ROOT: path.resolve(import.meta.dirname, "../../.."),
    CAREER_OPS_ROOT: root,
    CAREER_OPS_DATA_DIR: root,
    CAREER_OPS_FOLLOWUPS: undefined,
    CAREER_OPS_FOLLOWUPS_LOCK: undefined,
    CAREER_OPS_WEB_FOLLOWUPS_LOCK_TIMEOUT_MS: undefined,
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const apply = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  apply(env);
  t.after(() => {
    apply(previous);
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return { folder, log: path.join(root, "data", "follow-ups.md") };
}

const diskFull = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

/** Fill the disk: the write that carries the new row stops after `keep` of its
 *  bytes, whichever way the route writes it. `before` and `after` are what someone
 *  else adds to the log around that write. */
async function onFullDisk(t, keep, run, { before = () => {}, after = () => {} } = {}) {
  const real = { writeFileSync: fs.writeFileSync, appendFileSync: fs.appendFileSync, writeSync: fs.writeSync, closeSync: fs.closeSync };
  let full = false;
  for (const name of ["writeFileSync", "appendFileSync"]) {
    t.mock.method(fs, name, (file, data, ...rest) => {
      const bytes = Buffer.from(data);
      const rowAt = bytes.indexOf("Fixture Labs");
      // appendFileSync writes through writeFileSync, so fail the outer call only.
      if (rowAt === -1 || full) return real[name](file, data, ...rest);
      full = true;
      before();
      real[name](file, bytes.subarray(0, keep(bytes, rowAt)), ...rest);
      after();
      throw diskFull();
    });
  }
  // writeSync reports a short write by its count, and only the next one fails.
  // When everything was written, the error comes from closing the file.
  let failing = null;
  let whole = false;
  t.mock.method(fs, "writeSync", (fd, data, ...rest) => {
    if (fd === failing) throw diskFull();
    const bytes = Buffer.from(data);
    const rowAt = bytes.indexOf("Fixture Labs");
    if (rowAt === -1 || full) return real.writeSync(fd, data, ...rest);
    full = true;
    before();
    const part = bytes.subarray(0, keep(bytes, rowAt));
    if (part.length) real.writeSync(fd, part);
    after();
    failing = fd;
    whole = part.length === bytes.length;
    if (!part.length) throw diskFull();
    return part.length;
  });
  t.mock.method(fs, "closeSync", (fd) => {
    real.closeSync(fd);
    if (fd !== failing) return;
    failing = null;
    if (whole) throw diskFull();
  });
  try {
    return await run();
  } finally {
    t.mock.restoreAll();
    assert.ok(full, "the simulated full disk was never reached");
  }
}

const upToContact = (bytes) => bytes.indexOf(" asked about");
const insideTheRow = (_bytes, rowAt) => rowAt + 4;
// The whole row is in the file, and only then does the write report the error.
const allOfIt = (bytes) => bytes.length;

for (const [where, keep] of [["inside the row", insideTheRow], ["after the contact", upToContact], ["after the whole row", allOfIt]]) {
  test(`a disk that fills ${where} leaves the log as it was, and a retry adds one row`, async (t) => {
    const { log } = fixture(t);
    fs.writeFileSync(log, EXISTING);

    const failed = await onFullDisk(t, keep, logFollowup);
    assert.equal(failed.status, 500);
    assert.equal(fs.readFileSync(log, "utf8"), EXISTING, "the failed save changed the log");
    assert.deepEqual(fs.readdirSync(path.dirname(log)), ["follow-ups.md"], "the failed save left a file behind");

    const saved = await logFollowup();
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).num, 2);
    assert.equal(fs.readFileSync(log, "utf8"), `${EXISTING}| 2 ${NEW_ROW}`);
    assert.equal(parseFollowups(fs.readFileSync(log, "utf8")).filter((f) => f.appNum === 7).length, 1);
  });
}

test("a row that is written a few bytes at a time is saved whole", async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  const writeSync = fs.writeSync;
  t.mock.method(fs, "writeSync", (fd, data, offset, ...rest) =>
    Buffer.isBuffer(data) ? writeSync(fd, data, offset ?? 0, Math.min(7, data.length - (offset ?? 0))) : writeSync(fd, data, offset, ...rest));
  const saved = await logFollowup();
  t.mock.restoreAll();
  assert.equal(saved.status, 200);
  assert.equal(fs.readFileSync(log, "utf8"), `${EXISTING}| 2 ${NEW_ROW}`);
});

test("a disk that fills while the log is created leaves nothing in it, and a retry creates a whole one", async (t) => {
  const { log } = fixture(t);
  assert.equal((await onFullDisk(t, insideTheRow, logFollowup)).status, 500);
  assert.equal(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "", "", "the failed save left a partial log");
  assert.equal((await logFollowup()).status, 200);
  assert.equal(fs.readFileSync(log, "utf8"), `# Follow-ups\n\n${HEADER}| 1 ${NEW_ROW}`);
});

const BY_HAND = "| 2 | 5 | 2026-12-01 | Example Works | Analyst | Email | Kim | by hand |\n";

test("a row added by hand while the save runs is kept", async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  const readFileSync = fs.readFileSync;
  let added = false;
  t.mock.method(fs, "readFileSync", (file, ...rest) => {
    const read = readFileSync(file, ...rest);
    if (!added && path.basename(String(file)) === "follow-ups.md") {
      added = true;
      fs.appendFileSync(log, BY_HAND);
    }
    return read;
  });
  const saved = await logFollowup();
  t.mock.restoreAll();
  assert.ok(added, "the row was never added by hand");
  assert.equal(saved.status, 200);
  assert.equal(fs.readFileSync(log, "utf8"), `${EXISTING}${BY_HAND}| 2 ${NEW_ROW}`);
});

for (const when of ["before", "after"]) {
  test(`a row added by hand during a failed save is kept (${when})`, async (t) => {
    const { log } = fixture(t);
    fs.writeFileSync(log, EXISTING);
    // The next write goes to the real file: `full` is set by then.
    const failed = await onFullDisk(t, insideTheRow, logFollowup, { [when]: () => fs.appendFileSync(log, BY_HAND) });
    assert.equal(failed.status, 500);
    // Not safe to simply try again: the page has to say so.
    assert.match((await failed.json()).error, /^Check the end of the follow-up log before you try again\..*ENOSPC/);
    const left = fs.readFileSync(log, "utf8");
    assert.ok(left.startsWith(EXISTING));
    assert.ok(left.includes(BY_HAND), "the row added by hand is gone");
  });
}

for (const [which, row] of [["another row", BY_HAND], ["the very same row", `| 2 ${NEW_ROW}`]]) {
  test(`a save that wrote nothing leaves ${which} added by hand meanwhile`, async (t) => {
    const { log } = fixture(t);
    fs.writeFileSync(log, EXISTING);
    const failed = await onFullDisk(t, () => 0, logFollowup, { after: () => fs.appendFileSync(log, row) });
    assert.equal(failed.status, 500);
    // Nothing of this save is in the log, so no warning about a leftover.
    assert.doesNotMatch((await failed.json()).error, /Check the end/);
    assert.equal(fs.readFileSync(log, "utf8"), `${EXISTING}${row}`);
  });
}

test("a log that is replaced right before the cut keeps everything in the new file", {
  skip: process.platform === "win32" && "an open file can't be replaced",
}, async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  const newer = `${EXISTING}${BY_HAND}`;
  let replaced = false;
  for (const name of ["truncateSync", "ftruncateSync"]) {
    const real = fs[name];
    t.mock.method(fs, name, (...args) => {
      if (!replaced) {
        replaced = true;
        fs.writeFileSync(`${log}.new`, newer);
        fs.renameSync(`${log}.new`, log);
      }
      return real(...args);
    });
  }
  assert.equal((await onFullDisk(t, insideTheRow, logFollowup)).status, 500);
  assert.ok(replaced, "the log was never replaced");
  assert.equal(fs.readFileSync(log, "utf8"), newer);
});

test("a log replaced by a shorter one during a failed save is left alone", async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  const shorter = "# Follow-ups\n";
  const failed = await onFullDisk(t, insideTheRow, logFollowup, { after: () => fs.writeFileSync(log, shorter) });
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /^Check the end of the follow-up log/);
  assert.equal(fs.readFileSync(log, "utf8"), shorter);
});

test("a half row that cannot be taken back out is reported", async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  for (const name of ["truncateSync", "ftruncateSync"]) {
    t.mock.method(fs, name, () => {
      throw Object.assign(new Error("EIO: i/o error, ftruncate"), { code: "EIO" });
    });
  }
  const failed = await onFullDisk(t, insideTheRow, logFollowup);
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /^Check the end of the follow-up log before you try again\..*ENOSPC/);
});

test("a log that cannot be read is left alone, not taken for a new one", async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...rest) => {
    if (path.basename(String(file)) !== "follow-ups.md") return readFileSync(file, ...rest);
    throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
  });
  const failed = await logFollowup();
  t.mock.restoreAll();
  assert.equal(failed.status, 500);
  assert.equal(fs.readFileSync(log, "utf8"), EXISTING);
});

test("bytes already in the log are kept, also when they are not valid UTF-8", async (t) => {
  const { log } = fixture(t);
  // "café" as Latin-1, CRLF line ends, and no newline at the end of the file.
  const original = Buffer.concat([
    Buffer.from(`${HEADER}| 1 | 4 | 2026-11-20 | caf`.replace(/\n/g, "\r\n")),
    Buffer.from([0xe9]),
    Buffer.from(" | Engineer | Email | Sam | sent |"),
  ]);
  fs.writeFileSync(log, original);
  assert.equal((await logFollowup()).status, 200);
  assert.deepEqual(fs.readFileSync(log), Buffer.concat([original, Buffer.from(`\n| 2 ${NEW_ROW}`)]));
});

test("a private log stays private", { skip: process.platform === "win32" && "POSIX permissions" }, async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  fs.chmodSync(log, 0o600);
  assert.equal((await logFollowup()).status, 200);
  assert.equal(fs.statSync(log).mode & 0o777, 0o600);
  // Wider than the umask allows a new file to be: kept exactly, not narrowed.
  fs.chmodSync(log, 0o666);
  assert.equal((await logFollowup()).status, 200);
  assert.equal(fs.statSync(log).mode & 0o777, 0o666);
});

test("a read-only log is refused", {
  skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs POSIX permissions and a non-root user",
}, async (t) => {
  const { log } = fixture(t);
  fs.writeFileSync(log, EXISTING);
  fs.chmodSync(log, 0o444);
  const refused = await logFollowup();
  assert.equal(refused.status, 500);
  // Nothing was added, so no warning about a leftover.
  assert.doesNotMatch((await refused.json()).error, /Check the end/);
  assert.equal(fs.readFileSync(log, "utf8"), EXISTING);
});

function link(t, target, alias) {
  try {
    fs.symlinkSync(target, alias, "file");
    return true;
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    t.skip("symlink creation requires Windows Developer Mode or elevation");
    return false;
  }
}

test("a linked log stays a link, and the row lands in the linked file", async (t) => {
  const { folder, log } = fixture(t);
  const target = path.join(folder, "private-follow-ups.md");
  fs.writeFileSync(target, EXISTING);
  if (!link(t, target, log)) return;
  assert.equal((await logFollowup()).status, 200);
  assert.ok(fs.lstatSync(log).isSymbolicLink(), "the save replaced the link");
  assert.equal(fs.readFileSync(target, "utf8"), `${EXISTING}| 2 ${NEW_ROW}`);
});

test("a linked log whose folder is missing is refused, not started over", async (t) => {
  const { folder, log } = fixture(t);
  const away = path.join(folder, "unplugged-drive");
  if (!link(t, path.join(away, "follow-ups.md"), log)) return;
  const refused = await logFollowup();
  assert.equal(refused.status, 500);
  assert.doesNotMatch((await refused.json()).error, /Check the end/);
  assert.equal(fs.existsSync(away), false, "the save created the missing folder");
});
