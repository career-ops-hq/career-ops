import { createHash } from "node:crypto";
import { companySlug } from "./company-slug.mjs";
import { studyPlanDayTopic } from "./interview-study.mjs";

export { studyPlanDayTopic };

function hasWordMaterial(value) {
  return /[\p{L}\p{N}]/u.test(value);
}

function hasNonLatinLetters(value) {
  for (const ch of value) {
    if (/\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch)) return true;
  }
  return false;
}

/**
 * Derive a filesystem-safe, distinct slug component for an interview company or role.
 * Preserves `companySlug()` for Latin/ASCII names, while appending a deterministic
 * short hash whenever non-Latin characters are present (both pure non-Latin like
 * `東京` vs `大阪` and mixed-script like `Acme 東京` vs `Acme 大阪`) so distinct names
 * never collide on a shared filename. Returns `null` if the string carries no
 * letters or digits at all.
 *
 * @param {string} value
 * @returns {string | null}
 */
export function stablePrepSlugPart(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed || !hasWordMaterial(trimmed)) return null;
  const ascii = companySlug(trimmed)?.slug;
  if (ascii && !hasNonLatinLetters(trimmed)) return ascii;
  const digest = createHash("sha256").update(trimmed).digest("hex").slice(0, 8);
  return ascii ? `${ascii}-${digest}` : `id-${digest}`;
}

/**
 * Resolve the shared debrief markdown filename under `interview-prep/` matching
 * `modes/interview/debrief.md`'s `{company-slug}-{role-slug}.md` convention.
 *
 * @param {string} company
 * @param {string} [role]
 * @returns {string | null}
 */
export function resolveDebriefFileName(company, role = "") {
  const companyPart = stablePrepSlugPart(company);
  if (!companyPart) return null;
  const rolePart = stablePrepSlugPart(role);
  return rolePart ? `${companyPart}-${rolePart}.md` : `${companyPart}.md`;
}

/**
 * Format the canonical title line written at the top of a new debrief file.
 *
 * @param {string} company
 * @param {string} [role]
 * @returns {string}
 */
export function debriefHeaderLine(company, role = "") {
  const co = String(company || "").trim();
  const r = String(role || "").trim();
  return `# Interview Prep & Debrief: ${co}${r ? ` — ${r}` : ""}`;
}

function normalizeHeaderBody(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Return false only when an existing debrief file has an `# Interview Prep...:`
 * title heading for a different `(company, role)` pair (e.g. `Acme` + `AI Engineer`
 * vs `Acme AI` + `Engineer`), preventing silent cross-application appends.
 *
 * @param {string} existingMarkdown
 * @param {string} company
 * @param {string} [role]
 * @returns {boolean}
 */
export function debriefHeadingMatches(existingMarkdown, company, role = "") {
  const match = /^#\s+Interview Prep(?:\s*&\s*Debrief)?\s*:\s*(.+)$/im.exec(String(existingMarkdown || ""));
  if (!match) return true;
  const co = String(company || "").trim();
  const r = String(role || "").trim();
  const expected = normalizeHeaderBody(`${co}${r ? ` — ${r}` : ""}`);
  return normalizeHeaderBody(match[1]) === expected;
}

/**
 * Derive a deterministic collision-free debrief filename when the canonical
 * `{company-slug}-{role-slug}.md` file already belongs to another pair.
 *
 * @param {string} company
 * @param {string} [role]
 * @returns {string | null}
 */
export function resolveDisambiguatedDebriefFileName(company, role = "") {
  const canonical = resolveDebriefFileName(company, role);
  if (!canonical) return null;
  const digest = createHash("sha256")
    .update(`${String(company || "").trim()}\0${String(role || "").trim()}`)
    .digest("hex")
    .slice(0, 8);
  return `${canonical.slice(0, -3)}-${digest}.md`;
}

/**
 * Determine the round number for an appended `## Round [N] Debrief — [YYYY-MM-DD]` section.
 * Honors an explicit leading round number if supplied, otherwise increments past the
 * highest `## Round N` heading already in the file.
 *
 * @param {string} existingMarkdown
 * @param {string} [roundLabel]
 * @returns {number}
 */
export function nextDebriefRoundNumber(existingMarkdown, roundLabel = "") {
  const explicit = /^\s*(?:round\s+)?(\d+)\b/i.exec(String(roundLabel || ""));
  if (explicit) {
    const parsed = Number.parseInt(explicit[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  let maxRound = 0;
  const re = /^##\s+Round\s+(\d+)\b/gm;
  let match;
  while ((match = re.exec(String(existingMarkdown || ""))) !== null) {
    const n = Number.parseInt(match[1], 10);
    if (n > maxRound) maxRound = n;
  }
  return maxRound + 1;
}

/**
 * Format a `## Round [N] Debrief — [YYYY-MM-DD]` entry compatible with
 * `modes/interview/debrief.md` Step 8 so CLI and web debriefs share one history.
 *
 * @param {{ roundNumber: number; date: string; role?: string; roundType?: string; confidence: number; question?: string; answer?: string; notes?: string }} input
 * @returns {string}
 */
export function formatDebriefSection({
  roundNumber,
  date,
  role = "",
  roundType = "",
  confidence,
  question = "",
  answer = "",
  notes = "",
}) {
  return (
    `\n## Round ${roundNumber} Debrief — ${date}\n\n` +
    `**Interviewer:** Self-logged (Web UI)\n` +
    `**Round type:** ${roundType || "Interview"}\n` +
    `**Role:** ${role || "N/A"}\n` +
    `**Confidence:** ${confidence}/5\n\n` +
    `### Questions Asked\n` +
    (question ? `- ${question}\n\n` : "- N/A\n\n") +
    `### Response Summary\n` +
    `${answer || "N/A"}\n\n` +
    `### Notes & Next Steps\n` +
    `${notes || "None"}\n`
  );
}

/**
 * Validate and clamp optional debrief confidence (`1..5`).
 *
 * @param {unknown} raw
 * @returns {{ ok: true; value: number } | { ok: false; error: string }}
 */
export function parseDebriefConfidence(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: 3 };
  }
  if (typeof raw !== "number" && typeof raw !== "string") {
    return { ok: false, error: "Confidence must be a number between 1 and 5" };
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return { ok: false, error: "Confidence must be a finite number" };
  }
  return { ok: true, value: Math.min(5, Math.max(1, Math.round(num))) };
}
