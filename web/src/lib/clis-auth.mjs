import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * @typedef {{
 *   mkdirSync?: typeof fs.mkdirSync;
 *   writeFileSync?: typeof fs.writeFileSync;
 *   chmodSync?: typeof fs.chmodSync;
 *   renameSync?: typeof fs.renameSync;
 *   rmSync?: typeof fs.rmSync;
 * }} EnvWriteOps
 */

/**
 * Atomically write `.career-ops.env` with owner-only `0o600` permissions.
 * If any step throws (write, chmod, or rename), any staging temp file is
 * removed and the existing `.career-ops.env` stays intact.
 *
 * @param {string} file
 * @param {string} content
 * @param {EnvWriteOps} [ops]
 */
export function atomicWrite0600(file, content, ops = {}) {
  const mkdir = ops.mkdirSync ?? fs.mkdirSync;
  const write = ops.writeFileSync ?? fs.writeFileSync;
  const chmod = ops.chmodSync ?? fs.chmodSync;
  const rename = ops.renameSync ?? fs.renameSync;
  const rm = ops.rmSync ?? fs.rmSync;

  const dir = path.dirname(file);
  mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  try {
    write(tmp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      chmod(tmp, 0o600);
    } catch {
      /* POSIX mode bits are best-effort on Windows */
    }
    rename(tmp, file);
  } catch (err) {
    try {
      rm(tmp, { force: true });
    } catch {
      /* preserve original write error */
    }
    throw err;
  }
}
