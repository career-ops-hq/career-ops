// Formatting for the run logs /api/runs/save writes as markdown. The CLI
// assistant reads those logs back later, so their shape has to survive
// whatever a request puts in the fields.

export const MAX_RUN_OUTPUT_CHARS = 100_000;

/**
 * A field meant for one line stays on one line: a newline in it would start
 * a heading of its own in the log.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function oneLine(value) {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return text.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
}

/**
 * The run's output, cut to its last MAX_RUN_OUTPUT_CHARS characters when it
 * is longer: the end is where the verdict is. Anything but a string is empty.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function boundedOutput(value) {
  const text = typeof value === "string" ? value : "";
  if (text.length <= MAX_RUN_OUTPUT_CHARS) return text;
  return `[earlier output truncated]\n${text.slice(-MAX_RUN_OUTPUT_CHARS)}`;
}
