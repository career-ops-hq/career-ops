import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// THE one place every user-layer write goes through. The core's #1 historical
// pain was data-loss (#649/#704/#920/#958); these guards make a web write
// crash-safe + non-clobbering by construction:
//   - atomic: write a UNIQUE temp file (pid + uuid → no concurrent-write race on
//     a single long-lived Next pid) in the SAME dir, then rename (atomic on POSIX),
//     so a kill mid-write can never truncate the real file.
//   - backup: optionally snapshot the prior contents to {file}.bak-{ts} before
//     overwriting, so a bad write is recoverable even though user files are gitignored.
//
// Both intermediate files carry the SAME content as the user-layer file they
// stand in for, so both have to stay unstageable: see .gitignore's `*.bak*` and
// `*.tmp*` rules and the probes in tests/user-layer-gitignored.test.mjs.
//
// NOT YET SHARED WITH THE CORE: tracker-utils.mjs renames through
// renameSyncWithRetry, which survives the Windows destination-handle contention
// #3006/#3046 catalogued. Its backoff is a BLOCKING Atomics.wait — correct for a
// CLI holding a lock, wrong inside a Next request handler, where it would stall
// the event loop for every other request. Adopting it here wants an async
// atomicWrite rather than a copy of the sync one.

function realWriteDirectory(directory: string): string {
  try {
    return fs.realpathSync.native(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // A new file can need new directories. Preserve that suffix after the
    // existing directory has been resolved by the filesystem.
    const parent = path.dirname(directory);
    const name = path.basename(directory);
    if (parent === directory || name === "..") throw error;
    return path.join(/* turbopackIgnore: true */ realWriteDirectory(parent), name);
  }
}

/** Resolve a user-selected CV or profile before replacing it. The core's
 *  userFileWriteTarget comes from the separately installed CLI and can
 *  normalize paths lexically. Web writes resolve each parent on disk here. */
export function resolveUserFileWriteTarget(file: string): string {
  let target = file;
  for (let hops = 0; hops < 40; hops++) {
    const parent = realWriteDirectory(path.dirname(target));
    target = path.join(/* turbopackIgnore: true */ parent, path.basename(target));
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return target;
    }
    if (!stat.isSymbolicLink()) return target;
    const link = fs.readlinkSync(target);
    // The filesystem must see the link's directory components in their
    // original order before we join the canonical parent and filename.
    target = path.isAbsolute(link) ? link : `${parent}${path.sep}${link}`;
  }
  throw new Error(`${file}: too many levels of symbolic links`);
}

/** Permission bits of the regular file at `file`. Undefined when there is none,
 *  or for a symlink: the rename replaces the link, not what it points at. */
function existingFileMode(file: string): number | undefined {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? stat.mode & 0o777 : undefined;
  } catch {
    return undefined;
  }
}

export function atomicWrite(file: string, content: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Same shape as the core's writeFileAtomic (tracker-utils.mjs): dot-prefixed,
  // in the destination's own directory, `.tmp` suffixed. It used to be
  // `${file}.tmp-${pid}-${uuid}`, a SECOND shape that .gitignore's atomic-write
  // rule then had to cover separately — and did not.
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  try {
    // As in the core's writeFileAtomic: keep the mode of the file this replaces,
    // or one set to 600 comes back readable by others, and flush before the
    // rename, so a crash cannot leave the new name on missing content.
    const mode = existingFileMode(file);
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode, flush: true });
    // Creation honours the umask, so it can only narrow `mode`. Only then chmod:
    // some drives (exFAT) give every file one mode and can refuse a chmod.
    if (mode !== undefined && (fs.statSync(tmp).mode & 0o777) !== mode) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (err) {
    // MANDATORY, and the core does the same. The temp file holds a byte-for-byte
    // copy of what was about to become cv.md / profile.yml / portals.yml, so a
    // rename that throws — Windows contention for the destination handle
    // (#3006/#3046), ENOSPC, a read-only mount — leaves the user's own CV lying
    // in the repo under a second filename, one per failure, forever. Nothing
    // else ever removes it.
    //
    // The cleanup gets its own catch because `force: true` only suppresses
    // ENOENT — never EPERM/EBUSY, which is the same contention that brought us
    // into this branch and can hold the temp file too. An unguarded rmSync
    // would then replace the real diagnosis ("rename failed: EPERM") with a
    // second-order one about a file the caller never asked about, and the
    // leaked copy is still there either way. `err` is what propagates.
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Nothing better to do: the write already failed and the caller is about
      // to hear why. The leftover is unstageable (.gitignore `*.tmp*`).
    }
    throw err;
  }
}

/** Snapshot the file (if it has content) to a timestamped .bak before a write. */
export function backup(file: string): string | null {
  let cur: Buffer;
  try {
    cur = fs.readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  if (!cur.toString("utf8").trim()) return null;
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = `${file}.bak-${ts}`;
  // Once there is prior content, a failed backup must stop the replacement.
  // Even ENOENT here means backup creation failed, not that no source existed.
  fs.writeFileSync(bak, cur);
  return bak;
}

/** Atomic write that first backs up any existing content. Returns the backup path. */
export function atomicWriteWithBackup(file: string, content: string): string | null {
  const bak = backup(file);
  atomicWrite(file, content);
  return bak;
}
