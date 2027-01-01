// web/src/lib/cv-studio/data-root-read.mjs — read a file in the user's data root
// with one rule, and say why when it refuses.
//
// The CV Studio loads four user-layer files: the tailored HTML, the report,
// cv.md, and a jds/ capture for the reference panel. The rule for all four is
// the one readCaptureText used to spell out on its own: check the open handle,
// not the path, so a FIFO, a directory or a file swapped after the check is not
// read. A real read failure (EACCES, EIO) is thrown, never reported as a
// refusal, so the panel can say "could not read" instead of "unsupported".
//
// A symbolic link is the one place the callers differ, and that is what
// `refuseLinks` is for:
//
//   - true (the jds/ capture reader): any link is refused. The panel already
//     checked that exact file, and the check is on that file.
//   - false (cv.md, the report, the tailored HTML): a link is read, because
//     every other cv.md reader in core reads it too and people keep cv.md as a
//     link into a synced folder or a dotfiles repo. The data root is the user's
//     own directory, so "which file does my own cv.md point at" is the user's
//     answer to give, not one this reader should second-guess.
//
// An earlier version of this reader followed a link only when its target
// resolved inside the data root. That check cannot be bound to the open in
// Node: `fs` has no fd-relative open, `fstat` reports no location, and
// `realpathSync` plus a later `openSync` re-resolves the path, so a directory
// swapped for a link in between escapes the check. A guarantee that cannot be
// enforced is worse than no guarantee, so the containment claim is gone and the
// link is either refused or read, decided by the caller and stated here.
//
// Plain .mjs so `node --test` can import it with no build step (web/AGENTS.md).

import fs from "node:fs";

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

// open() with O_NOFOLLOW refuses a link with ELOOP (EMLINK on FreeBSD). A link
// loop is the same verdict even when links are followed: there is no file at the
// end of it to read. ENAMETOOLONG is deliberately not here: an over-long path is
// a path problem the caller should see, not evidence of a link.
const LINK_REFUSED = new Set(["ELOOP", "EMLINK"]);

/**
 * @typedef {{ status: "ok", text: string }
 *   | { status: "missing" | "link" | "not-file" | "refused" }} DataRootRead
 */

/**
 * Read a text file through an open handle, refusing a non-regular file, a link
 * the caller asked to refuse, or one the caller's `accept` predicate rejects.
 *
 * @param {string} file
 * @param {{
 *   accept?: (stat: import("node:fs").Stats) => boolean,
 *   refuseLinks?: boolean,
 * }} [options]
 * @returns {DataRootRead}
 * @throws {NodeJS.ErrnoException} Any error other than "gone" or "is a link":
 *   EACCES, EIO and the rest stay real failures here, so the caller never
 *   reports an unreadable file as an absent or unsupported one.
 */
export function readDataRootFile(file, { accept = () => true, refuseLinks = true } = {}) {
  const opened = openForRead(file, refuseLinks);
  if (opened.status !== "open") return opened;

  try {
    const stat = fs.fstatSync(opened.fd);
    if (!stat.isFile()) return { status: "not-file" };
    if (!accept(stat)) return { status: "refused" };
    const buf = Buffer.alloc(stat.size);
    let read = 0;
    while (read < stat.size) {
      const got = fs.readSync(opened.fd, buf, read, stat.size - read, read);
      if (got === 0) break;
      read += got;
    }
    return { status: "ok", text: buf.subarray(0, read).toString("utf8") };
  } finally {
    fs.closeSync(opened.fd);
  }
}

/**
 * Open the file, refusing a link first when the caller refuses links.
 *
 * @param {string} file
 * @param {boolean} refuseLinks
 * @returns {{ status: "open", fd: number } | { status: "missing" | "link" }}
 */
function openForRead(file, refuseLinks) {
  if (refuseLinks) {
    try {
      // Windows has no O_NOFOLLOW, so the link is caught by name there; the flag
      // below closes the gap between this call and the open on POSIX.
      if (fs.lstatSync(file).isSymbolicLink()) return { status: "link" };
    } catch (err) {
      return classifyOpenError(err);
    }
  }

  const flags = fs.constants.O_RDONLY | NONBLOCK | (refuseLinks ? NOFOLLOW : 0);
  try {
    return { status: "open", fd: fs.openSync(file, flags) };
  } catch (err) {
    return classifyOpenError(err);
  }
}

/**
 * Map the two expected outcomes and let everything else through as a failure.
 *
 * @param {unknown} err
 * @returns {{ status: "missing" | "link" }}
 */
function classifyOpenError(err) {
  const code = /** @type {NodeJS.ErrnoException} */ (err)?.code;
  if (code === "ENOENT") return { status: "missing" };
  if (code && LINK_REFUSED.has(code)) return { status: "link" };
  throw err;
}