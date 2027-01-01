export const CV_CONFLICT_ERROR = "cv.md changed somewhere else. Your text is still in this tab.";

export const MAX_CV_BYTES = 200_000;
export const CV_TOO_LARGE_ERROR = "CV is too large (over 200KB)";

/**
 * The file on disk is the one this editor last saw. A save names that file by
 * the hash GET returned (SHA-256 of its text), not by repeating the text, so
 * the request stays the size of the new CV however large the old file is. A
 * missing file matches only an editor that also saw no file.
 *
 * @param {{ exists: boolean, hash: string }} disk
 * @param {{ exists: boolean, hash: string }} expected
 */
export function cvBaseMatches(disk, expected) {
  if (expected.exists !== disk.exists) return false;
  if (!disk.exists) return true;
  return disk.hash === expected.hash;
}

/**
 * Whether a CV save may replace the file. A save that does not name the file
 * it started from is refused, so a later autosave cannot overwrite a change
 * it never read.
 *
 * @param {{ exists: boolean, hash: string }} disk
 * @param {{ content?: unknown, backup?: unknown, expected?: { hash?: unknown, exists?: unknown } } | null} body
 * @returns {{ ok: true, backup: boolean } | { ok: false, status: number, error: string }}
 */
export function decideCvWrite(disk, body) {
  if (!body || typeof body.content !== "string") return { ok: false, status: 400, error: "content required" };
  if (Buffer.byteLength(body.content, "utf8") > MAX_CV_BYTES) {
    return { ok: false, status: 413, error: CV_TOO_LARGE_ERROR };
  }
  const expected = body.expected;
  if (!expected || typeof expected.hash !== "string" || typeof expected.exists !== "boolean" || !cvBaseMatches(disk, { exists: expected.exists, hash: expected.hash })) {
    return { ok: false, status: 409, error: CV_CONFLICT_ERROR };
  }
  return { ok: true, backup: body.backup !== false };
}

/**
 * The ingest screen replaces cv.md with the text it parsed. The body names
 * the file it read before that editing, so a change made during the review
 * is refused instead of overwritten.
 *
 * @param {string} content
 * @param {{ hash: string, exists: boolean }} base
 */
export function cvIngestSaveBody(content, base) {
  return {
    content,
    expected: { hash: base.hash, exists: base.exists },
  };
}
