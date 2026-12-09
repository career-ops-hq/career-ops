/**
 * The job description the CV Studio shows beside the editor (#7409).
 *
 * The Studio does not fetch a posting. It shows what is already archived: the
 * report's "## Job Description" section when the core credits it as an archive,
 * else this report's jds/ capture when that is a text file. The archive rules
 * belong to the core's check-jd-archive.mjs and are passed in as `archive`, so
 * the Studio and the validator cannot disagree on what counts as one.
 */

/** Tabs of the reference panel, in order. Preview first: it is the Studio's default view. */
export const REFERENCE_TABS = ["preview", "jd", "report"];

/** A capture larger than this is not inlined into the page. */
export const CAPTURE_TEXT_LIMIT = 200_000;

/** Capture extensions shown as text. A .pdf or .html capture is named, not rendered. */
const TEXT_CAPTURE = new Set([".md", ".txt"]);

/**
 * @typedef {{
 *   extractStrippedJdSection: (report: string) => string | null,
 *   hasEmbeddedJdArchive: (report: string) => boolean,
 *   detectJdSectionMarker: (report: string) => { category?: string, reason?: string } | null,
 * }} JdArchive
 *
 * @typedef {{ file: string, ext: string, text: string | null }} JdCapture
 *
 * @typedef {{ kind: "text", source: "report", text: string }
 *   | { kind: "text", source: "capture", file: string, text: string }
 *   | { kind: "missing", reason: "no-report" | "none" | "not-verbatim" | "capture-not-text", detail?: string, file?: string }} JobDescription
 */

/**
 * @param {{ reportText: string | null, archive: JdArchive, capture: JdCapture | null }} input
 * @returns {JobDescription}
 */
export function pickJobDescription({ reportText, archive, capture }) {
  const report = typeof reportText === "string" ? reportText : null;
  if (report !== null && archive.hasEmbeddedJdArchive(report)) {
    const text = archive.extractStrippedJdSection(report);
    if (text) return { kind: "text", source: "report", text };
  }
  if (capture && typeof capture.text === "string" && capture.text.trim()) {
    return { kind: "text", source: "capture", file: capture.file, text: capture.text.trim() };
  }
  if (capture) return { kind: "missing", reason: "capture-not-text", file: capture.file };
  if (report === null) return { kind: "missing", reason: "no-report" };
  const marker = archive.detectJdSectionMarker(report);
  if (marker) return { kind: "missing", reason: "not-verbatim", detail: typeof marker.reason === "string" ? marker.reason : undefined };
  return { kind: "missing", reason: "none" };
}

/** Whether a capture of this extension and size is inlined as text. */
export function isInlineCapture(ext, bytes) {
  return TEXT_CAPTURE.has(String(ext).toLowerCase()) && Number.isFinite(bytes) && bytes <= CAPTURE_TEXT_LIMIT;
}

/**
 * The tab a key moves to in the reference tablist (WAI-ARIA tabs: arrows wrap,
 * Home and End jump), or null for any other key.
 * @param {string} current
 * @param {string} key
 * @returns {string | null}
 */
export function referenceTabForKey(current, key) {
  const i = REFERENCE_TABS.indexOf(current);
  if (i < 0) return null;
  const n = REFERENCE_TABS.length;
  if (key === "ArrowRight" || key === "ArrowDown") return REFERENCE_TABS[(i + 1) % n];
  if (key === "ArrowLeft" || key === "ArrowUp") return REFERENCE_TABS[(i - 1 + n) % n];
  if (key === "Home") return REFERENCE_TABS[0];
  if (key === "End") return REFERENCE_TABS[n - 1];
  return null;
}
