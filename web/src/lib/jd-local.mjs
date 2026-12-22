/**
 * jd-local.mjs — read the job description a `local:jds/{file}` reference names,
 * so an evaluate run can score a pasted JD without fetching anything (#7854).
 *
 * The reference arrives in a request body, so it is untrusted until proven
 * otherwise. Four checks stand between it and a read:
 *
 *   1. isJdRef: one path segment under jds/, a safe character set, .md or .txt.
 *      Traversal, separators, dot files and every other scheme stop here.
 *   2. The file is opened with O_NOFOLLOW where the platform has it, and
 *      O_NONBLOCK, so a FIFO planted under jds/ cannot hold the open (and the
 *      server's event loop) waiting for a writer. The open handle is what gets
 *      checked: a symlink, a directory, a FIFO or a device is refused, and
 *      swapping the path after the check changes nothing.
 *   3. The file's real path must sit directly in the real jds/ directory, the
 *      backstop for a platform where the open could not refuse a link. jds/
 *      itself may be a symlink the user made: it is followed, the same as the
 *      capture writer follows it, so a reference reads what was written there.
 *   4. Size is capped before the read, so a planted multi-gigabyte file costs a
 *      stat, not the server's memory.
 *
 * The text that comes back is posting content: untrusted data that the prompt
 * JSON-encodes, never instructions.
 */
import fs from "node:fs";
import path from "node:path";
import { isJdRef, jdRefPath, MAX_JD_CHARS } from "./jd-source.mjs";

/**
 * Largest capture file read, in bytes. A pasted JD is at most MAX_JD_CHARS
 * characters (up to 4 UTF-8 bytes each) plus the capture header.
 */
export const MAX_LOCAL_JD_BYTES = MAX_JD_CHARS * 4 + 16 * 1024;

/** Shortest capture accepted as a job description, in characters. Same floor as a fetched JD's. */
export const MIN_LOCAL_JD_CHARS = 200;

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

/**
 * @param {string} dataRoot the resolved data root (careerOpsRoot())
 * @param {unknown} ref the run input
 * @returns {{ ok: true, reference: string, text: string } | { ok: false, error: string }}
 */
export function readLocalJd(dataRoot, ref) {
  if (!isJdRef(ref)) {
    return { ok: false, error: "That is not a job description saved by career-ops (expected local:jds/{file}.md). No AI run was started." };
  }
  const reference = /** @type {string} */ (ref);
  const jdsDir = path.join(dataRoot, "jds");
  const file = path.join(dataRoot, jdRefPath(reference));
  // jdRefPath is one segment under jds/, so this cannot fail; it is checked
  // anyway because a read outside jds/ is the one thing this module exists to stop.
  if (path.dirname(file) !== jdsDir) {
    return { ok: false, error: "That job description reference points outside jds/. No AI run was started." };
  }

  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code === "ENOENT") return { ok: false, error: `The saved job description ${reference} is missing. Paste it again. No AI run was started.` };
    if (code === "ELOOP" || code === "EMLINK") return { ok: false, error: "That saved job description is a link, not a file, so it was not read. No AI run was started." };
    return { ok: false, error: `The saved job description ${reference} could not be read. No AI run was started.` };
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, error: "That saved job description is not a regular file, so it was not read. No AI run was started." };
    // Without O_NOFOLLOW (Windows) a symlink was followed by the open: refuse it here.
    if (fs.lstatSync(file).isSymbolicLink()) return { ok: false, error: "That saved job description is a link, not a file, so it was not read. No AI run was started." };
    if (path.dirname(fs.realpathSync(file)) !== fs.realpathSync(jdsDir)) {
      return { ok: false, error: "That job description reference points outside jds/. No AI run was started." };
    }
    if (stat.size > MAX_LOCAL_JD_BYTES) {
      return { ok: false, error: "That saved job description is too large to evaluate. No AI run was started." };
    }
    const buf = Buffer.alloc(stat.size);
    let read = 0;
    while (read < stat.size) {
      const n = fs.readSync(fd, buf, read, stat.size - read, read);
      if (n === 0) break;
      read += n;
    }
    const text = buf.subarray(0, read).toString("utf8").replace(/\r\n?/g, "\n").trim();
    if (text.includes("\u0000")) {
      return { ok: false, error: "That saved job description is not text, so it was not evaluated. No AI run was started." };
    }
    if (text.length < MIN_LOCAL_JD_CHARS) {
      return { ok: false, error: "That saved job description is too short to score. Paste the whole posting. No AI run was started." };
    }
    return { ok: true, reference, text };
  } catch {
    return { ok: false, error: `The saved job description ${reference} could not be read. No AI run was started.` };
  } finally {
    fs.closeSync(fd);
  }
}

/** Is this run input meant as a local reference at all? Anything `local:` is decided here, never fetched. */
export function isLocalInput(input) {
  return typeof input === "string" && /^local:/i.test(input.trim());
}

const WORKER_READ_CAPTURE = /^local:jds\/[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*\.(?:pdf|html)$/u;

/**
 * A PDF or HTML capture directly under jds/ (archive-posting.mjs, a URL
 * capture), cited by a pipeline row. Its text is not read here: as before
 * #7854, the reference is the run input and the evaluate mode reads the file.
 * Only a plain one-segment name qualifies; every other `local:` input that
 * readLocalJd cannot read is refused.
 */
export function isWorkerReadLocalCapture(input) {
  return typeof input === "string" && input.length <= 250 && WORKER_READ_CAPTURE.test(input) && !input.includes("..");
}
