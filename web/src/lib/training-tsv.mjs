export const TRAINING_TSV_HEADER = "Date\tPlatform\tSubject\tScore\tStatus\tNotes";
export const VALID_TRAINING_STATUSES = ["Passed", "Completed", "In Progress"];

/**
 * Strip tabs and line breaks from a TSV cell value so user input can never
 * break column alignment or inject extra rows.
 *
 * @param {unknown} val
 * @param {string} [def]
 * @returns {string}
 */
export function sanitizeCell(val, def = "") {
  if (typeof val !== "string") return def;
  return val.replace(/[\t\r\n]+/g, " ").trim() || def;
}

/**
 * Normalize an assessment status string against the allowed enum values.
 *
 * @param {unknown} raw
 * @returns {"Passed" | "Completed" | "In Progress"}
 */
export function normalizeTrainingStatus(raw) {
  const cleaned = sanitizeCell(raw, "Completed");
  return VALID_TRAINING_STATUSES.includes(cleaned)
    ? /** @type {"Passed" | "Completed" | "In Progress"} */ (cleaned)
    : "Completed";
}

/**
 * Parse `data/assessments.tsv` rows into training assessment items.
 *
 * @param {string} content
 */
export function parseTrainingTsv(content) {
  const lines = String(content || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const assessments = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split("\t");
    if (parts.length >= 3) {
      assessments.push({
        id: `ass-${i}`,
        date: parts[0]?.trim() || "",
        platform: parts[1]?.trim() || "",
        subject: parts[2]?.trim() || "",
        score: parts[3]?.trim() || "N/A",
        status: normalizeTrainingStatus(parts[4]?.trim()),
        notes: parts[5]?.trim() || "",
      });
    }
  }
  return assessments;
}

/**
 * Format one validated TSV line using sanitized cell values.
 *
 * @param {{ date: string; platform: string; subject: string; score: string; status: string; notes: string }} row
 * @returns {string}
 */
export function formatTrainingTsvRow(row) {
  return `${row.date}\t${row.platform}\t${row.subject}\t${row.score}\t${row.status}\t${row.notes}\n`;
}
