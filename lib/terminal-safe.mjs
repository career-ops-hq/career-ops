// @ts-check

/**
 * terminal-safe.mjs — strip control characters from untrusted text before it
 * is written to a terminal (or a log an agent reads).
 *
 * A hostile or broken board can put ANSI escape sequences (or other C0/C1
 * control bytes) in a posting title, company, location or HTTP status line.
 * Echoed raw to stdout they can recolour or rewrite prior lines, set the
 * window title, or fake a "success" line — the same hazard verify-portals.mjs
 * documents for its own owner-name output.
 */

// C0 (0x00–0x1F), DEL (0x7F) and C1 (0x80–0x9F). Tab and newline are dropped
// too: callers print these on one-line summary rows.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * @param {unknown} text
 * @returns {string} the text with control characters removed; '' for null/undefined.
 */
export function safeForTerminal(text) {
  if (text === null || text === undefined) return '';
  return String(text).replace(CONTROL_CHARS, '');
}
