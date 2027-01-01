// The core tracker lock's error classification: acquireTrackerLock
// (tracker-utils.mjs) tags ONLY genuine contention with `.code = 'LOCK_TIMEOUT'`.
// A filesystem failure such as an ENOENT from a missing lock-dir parent must
// surface as itself, because retrying never resolves it (#3138).
//
// The web used to wrap this lock in lib/core/tracker-lock.ts and reported a
// LOCK_TIMEOUT as "busy, retry". The web now writes the tracker only by running
// set-status.mjs (#2901), which takes the lock itself, so the wrapper is gone;
// the contract below is what that core writer relies on.
//
// Run:  node --test tests/lib/tracker-lock-error-classification.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Same core-resolution / skip-if-absent pattern as tracker-lock.test.mjs.
const CORE =
  process.env.CAREER_OPS_ROOT ||
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreLock = path.join(CORE, "tracker-utils.mjs");

let acquireTrackerLock = null;
let skipCore = false;
try {
  ({ acquireTrackerLock } = await import(pathToFileURL(coreLock).href));
} catch (err) {
  const coreAbsent = !fs.existsSync(coreLock);
  const packageUnresolvable = err.url == null;
  const depsAbsent = !fs.existsSync(path.join(CORE, "node_modules"));
  if (err.code !== "ERR_MODULE_NOT_FOUND") throw err;
  if (coreAbsent) skipCore = `no core checkout at ${CORE}`;
  else if (packageUnresolvable && depsAbsent) skipCore = `core dependencies are not installed at ${CORE} (web-only checkout)`;
  else throw err;
}

test("the core: a genuine ENOENT from acquireTrackerLock is NOT tagged LOCK_TIMEOUT", { skip: skipCore }, async () => {
  const unreachableLockDir = path.join(os.tmpdir(), `no-such-parent-${Date.now()}-xyz`, "lockdir");
  await assert.rejects(
    () => acquireTrackerLock(unreachableLockDir, { timeoutMs: 2_000, retryMs: 50 }),
    (err) => {
      assert.equal(err.code, "ENOENT");
      assert.notEqual(err.code, "LOCK_TIMEOUT", "a filesystem failure must not be mistaken for lock contention");
      return true;
    },
  );
});

// Two environments cannot produce the refusal, and in both a green result would
// mean nothing:
//   - root: permission bits do not apply, mkdir simply succeeds.
//   - win32: a POSIX chmod mode maps onto the read-only attribute there, which
//     does not deny mkdir inside the directory. Measured on windows-latest.
const cannotRefuse =
  typeof process.getuid === "function" && process.getuid() === 0
    ? "running as root, permission bits do not apply"
    : process.platform === "win32"
      ? "win32: a POSIX mode cannot deny mkdir, so the refusal never happens"
      : false; // NOT null — node:test's `skip` option runs the body but still
        // reports SKIP for a null value, silently discarding the result.

// An EACCES/EPERM mkdir refusal is contention to the core (#2777), because on
// Windows that is what contention looks like. A folder that cannot be written to
// is not: like the ENOENT above, retrying never resolves it. The refusal in a
// writable folder, which is retried, is in scheduled-jobs-runner.test.mjs.
test("the core: an EACCES from a folder that cannot be written is NOT tagged LOCK_TIMEOUT", { skip: skipCore || cannotRefuse }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "trklock-eacces-"));
  const sealed = path.join(base, "sealed");
  fs.mkdirSync(sealed);
  fs.chmodSync(sealed, 0o500); // r-x: mkdir inside is refused with EACCES
  try {
    await assert.rejects(
      () => acquireTrackerLock(path.join(sealed, "lockdir"), { timeoutMs: 300, retryMs: 20 }),
      (err) => {
        assert.equal(err.code, "EACCES", `expected the refusal itself, got ${err.code}: ${err.message}`);
        return true;
      },
    );
  } finally {
    fs.chmodSync(sealed, 0o700);
    fs.rmSync(base, { recursive: true, force: true });
  }
});
