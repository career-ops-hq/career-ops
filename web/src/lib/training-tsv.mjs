const VALID_KINDS = ["skills-test", "take-home"];

/**
 * Clean single-line text before passing an argument to `assessment-log.mjs`.
 * Strips tabs and line breaks that `buildRow` rejects.
 *
 * @param {unknown} val
 * @returns {string}
 */
export function sanitizeCell(val) {
  if (typeof val !== "string") return "";
  return val.replace(/[\t\r\n]+/g, " ").trim();
}

/**
 * Parse an optional percentage value matching `assessment-log.mjs:parsePct`.
 * Accepts "70", "70%", "70.5 %"; treats blank, "-", "?", "n/a", "null" as null.
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parsePct(raw) {
  const s = String(raw ?? "").trim().replace(/%\s*$/, "").trim();
  if (!s || s === "-" || s === "?" || /^(n\/?a|null)$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Check whether an optional percentage field is explicitly omitted (`""`, `"-"`, `"N/A"`)
 * or a valid percentage value accepted by `assessment-log.mjs`.
 *
 * @param {unknown} raw
 * @returns {{ ok: true; value: string } | { ok: false; error: string }}
 */
export function validateOptionalPct(raw, label) {
  const cleaned = sanitizeCell(raw);
  if (!cleaned || cleaned === "-" || /^n\/?a$/i.test(cleaned)) {
    return { ok: true, value: "" };
  }
  if (cleaned.startsWith("--") || parsePct(cleaned) === null) {
    return {
      ok: false,
      error: `${label} must be a percentage (e.g. 70 or 70%), got "${cleaned}"`,
    };
  }
  return { ok: true, value: cleaned };
}

/**
 * Derive display outcome matching `assessment-log.mjs:summarize`.
 *
 * @param {{ threshold: number | null; score: number | null; kind?: string; submittedAt?: string | null }} row
 * @returns {"Passed" | "Failed" | "Recorded" | "Submitted" | "Take-Home"}
 */
export function deriveAssessmentStatus(row) {
  if (row.kind === "take-home") {
    return row.submittedAt ? "Submitted" : "Take-Home";
  }
  if (row.threshold !== null && row.score !== null) {
    return row.score >= row.threshold ? "Passed" : "Failed";
  }
  return "Recorded";
}

/**
 * Parse `data/assessments.tsv` rows matching `assessment-log.mjs:parseAssessments`.
 * Ignores `#` comment lines and skips malformed lines without fabricating fields.
 *
 * @param {string} content
 */
export function parseTrainingTsv(content) {
  const assessments = [];
  let rowIndex = 0;
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const cells = trimmed.split("\t").map((c) => c.trim());
    const [
      date = "",
      company = "",
      reportRaw = "",
      platform = "",
      subject = "",
      thresholdRaw = "",
      scoreRaw = "",
      staleRaw = "",
      kindRaw = "",
      deadlineRaw = "",
      deliverableRaw = "",
      requirementsUrlRaw = "",
      submittedAtRaw = "",
      proofRaw = "",
    ] = cells;
    const kind = kindRaw === "" || kindRaw === "-" ? "skills-test" : kindRaw;
    if (cells.length < 5 || !date || !company || !platform || !subject || !VALID_KINDS.includes(kind)) {
      continue;
    }

    const norm = (v) => (v === "" || v === "-" ? null : v);
    const threshold = parsePct(thresholdRaw);
    const score = parsePct(scoreRaw);
    const submittedAt = norm(submittedAtRaw);
    rowIndex += 1;

    assessments.push({
      id: `ass-${rowIndex}`,
      date,
      company,
      reportNum: norm(reportRaw),
      platform,
      subject,
      threshold,
      score,
      status: deriveAssessmentStatus({ threshold, score, kind, submittedAt }),
      staleNote: norm(staleRaw) || "",
      kind,
      deadline: norm(deadlineRaw),
      deliverable: norm(deliverableRaw),
      requirementsUrl: norm(requirementsUrlRaw),
      submittedAt,
      proof: norm(proofRaw),
    });
  }
  return assessments.reverse();
}
