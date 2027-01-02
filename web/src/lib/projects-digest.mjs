import { normalizeTextKey } from "./core/normalize-text-key.mjs";

export const DIGEST_HEADING_SEPARATOR_RE = /\s+[—–-]{1,2}\s+/;

/**
 * Canonical dedup key matching `add-entry.mjs:normalizeKey`.
 *
 * @param {string} name
 * @returns {string}
 */
export function projectDedupKey(name) {
  return typeof name === "string" ? normalizeTextKey(name) : "";
}

/**
 * Whether `name` contains the heading `<name> — <tagline>` separator that
 * `add-entry.mjs:digestEntryName` splits on.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function hasDigestHeadingSeparator(name) {
  return DIGEST_HEADING_SEPARATOR_RE.test(String(name || ""));
}

/**
 * Split a `## <Name> — <tagline>` heading using the same separator rule as
 * `add-entry.mjs:digestEntryName`.
 *
 * @param {string} heading
 * @returns {{ name: string; tagline: string }}
 */
export function splitDigestHeading(heading) {
  const match = DIGEST_HEADING_SEPARATOR_RE.exec(String(heading || ""));
  if (!match) {
    return { name: String(heading || "").trim(), tagline: "" };
  }
  return {
    name: heading.slice(0, match.index).trim(),
    tagline: heading.slice(match.index + match[0].length).trim(),
  };
}

const LINE_SEPARATOR_RE = /\r\n?|\n|\u2028|\u2029/g;

/**
 * Format a portfolio project into an `article-digest.md` markdown section
 * compatible with `add-entry.mjs`.
 *
 * @param {{ name: string; description?: string; skills?: string[]; metrics?: string; link?: string }} project
 * @returns {string}
 */
export function formatProjectDigestEntry({ name, description = "", skills = [], metrics = "", link = "" }) {
  const cleanName = String(name || "").replace(LINE_SEPARATOR_RE, " ").trim();
  if (!projectDedupKey(cleanName)) {
    throw new Error("Project name must contain at least one letter or digit");
  }
  if (hasDigestHeadingSeparator(cleanName)) {
    throw new Error('Project name cannot contain heading separator dashes (" - ", " -- ", " — ")');
  }
  const cleanedSkills = skills.map((s) => String(s || "").replace(LINE_SEPARATOR_RE, " ").trim()).filter(Boolean);
  if (cleanedSkills.some((s) => s.includes(","))) {
    throw new Error("Individual skill entries cannot contain commas");
  }

  // Normalize CR, LF, CRLF, U+2028, and U+2029 before choosing between an
  // inline `## <name> — <desc>` heading and a multi-line `**Summary:**` body.
  const cleanDesc = String(description || "").replace(LINE_SEPARATOR_RE, "\n").trim();
  const firstDescLine = cleanDesc ? cleanDesc.split("\n")[0].trim() : "";
  const heading = firstDescLine && firstDescLine.length <= 90 && !cleanDesc.includes("\n")
    ? `## ${cleanName} — ${firstDescLine}`
    : `## ${cleanName}`;

  const lines = [heading, ""];
  if (cleanDesc && heading === `## ${cleanName}`) {
    lines.push(`**Summary:** ${cleanDesc.replace(/\n+/g, " ")}`);
  }
  if (metrics.trim()) {
    lines.push(`**Hero metrics:** ${metrics.replace(LINE_SEPARATOR_RE, " ").trim()}`);
  }
  if (cleanedSkills.length > 0) {
    lines.push(`**Skills:** ${cleanedSkills.join(", ")}`);
  }
  if (link.trim()) {
    lines.push(`**Link:** ${link.trim()}`);
  }
  if (lines.length === 2) {
    lines.push("Portfolio project proof point.");
  }
  return lines.join("\n");
}

/**
 * Validate structured project records before returning them to the UI so
 * malformed arrays like `[null]` or `{ skills: "Go" }` produce a clear format error.
 *
 * @param {unknown} items
 * @returns {{ ok: true; projects: Array<{ id: string; name: string; description: string; skills: string[]; metrics: string; link?: string }> } | { ok: false; error: string }}
 */
export function validateProjectRecords(items) {
  if (!Array.isArray(items)) {
    return { ok: false, error: "Projects payload format is invalid (expected an array)" };
  }
  const validated = [];
  for (let i = 0; i < items.length; i++) {
    const rec = items[i];
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      return { ok: false, error: `Invalid project record at index ${i} (expected an object)` };
    }
    const obj = /** @type {Record<string, unknown>} */ (rec);
    if (typeof obj.id !== "string" || !obj.id.trim()) {
      return { ok: false, error: `Invalid project record at index ${i}: missing id` };
    }
    if (typeof obj.name !== "string" || !obj.name.trim()) {
      return { ok: false, error: `Invalid project record at index ${i}: missing name` };
    }
    if (obj.description !== undefined && typeof obj.description !== "string") {
      return { ok: false, error: `Invalid project record at index ${i}: description must be a string` };
    }
    if (obj.metrics !== undefined && typeof obj.metrics !== "string") {
      return { ok: false, error: `Invalid project record at index ${i}: metrics must be a string` };
    }
    if (obj.skills !== undefined && (!Array.isArray(obj.skills) || obj.skills.some((s) => typeof s !== "string"))) {
      return { ok: false, error: `Invalid project record at index ${i}: skills must be an array of strings` };
    }
    if (obj.link !== undefined && typeof obj.link !== "string") {
      return { ok: false, error: `Invalid project record at index ${i}: link must be a string` };
    }
    validated.push({
      id: obj.id,
      name: obj.name.trim(),
      description: (obj.description || "").trim(),
      skills: (obj.skills || []).map((s) => s.trim()).filter(Boolean),
      metrics: (obj.metrics || "").trim(),
      ...(obj.link?.trim() ? { link: obj.link.trim() } : {}),
    });
  }
  return { ok: true, projects: validated };
}

/**
 * Parse `article-digest.md` `## ` sections into structured project items.
 * Preserves existing sections authored by `/career-ops add` or `add-entry.mjs`.
 *
 * @param {string} markdown
 * @returns {Array<{ id: string; name: string; description: string; skills: string[]; metrics: string; link?: string }>}
 */
export function parseArticleDigestProjects(markdown) {
  const lines = String(markdown || "").replace(LINE_SEPARATOR_RE, "\n").split("\n");
  const sections = [];
  let current = null;

  for (const line of lines) {
    const h2 = /^##\s+(.*\S)\s*$/.exec(line);
    if (h2) {
      if (current) sections.push(current);
      current = { heading: h2[1], body: [] };
      continue;
    }
    if (/^#\s+/.test(line)) {
      if (current) {
        sections.push(current);
        current = null;
      }
      continue;
    }
    if (current && !/^---+\s*$/.test(line.trim())) {
      current.body.push(line);
    }
  }
  if (current) sections.push(current);

  const projects = [];
  const usedIds = new Set();

  for (let idx = 0; idx < sections.length; idx++) {
    const sec = sections[idx];
    const { name, tagline } = splitDigestHeading(sec.heading);
    if (!name) continue;

    let description = tagline;
    let metrics = "";
    const skills = [];
    let link = "";
    const extraNotes = [];

    for (const rawLine of sec.body) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const summaryMatch = /^\*\*Summary:\*\*\s*(.+)$/i.exec(trimmed);
      if (summaryMatch) {
        description = summaryMatch[1].trim();
        continue;
      }

      const metricsMatch = /^\*\*Hero metrics:\*\*\s*(.+)$/i.exec(trimmed);
      if (metricsMatch) {
        metrics = metricsMatch[1].trim();
        continue;
      }

      const skillsMatch = /^\*\*(?:Skills|Stack|Technologies):\*\*\s*(.+)$/i.exec(trimmed);
      if (skillsMatch) {
        for (const token of skillsMatch[1].split(",")) {
          const clean = token.trim();
          if (clean) skills.push(clean);
        }
        continue;
      }

      const linkMatch = /^\*\*Link:\*\*\s*(.+)$/i.exec(trimmed);
      if (linkMatch) {
        const candidate = linkMatch[1].trim();
        try {
          const u = new URL(candidate);
          if (u.protocol === "http:" || u.protocol === "https:") {
            link = u.href;
          }
        } catch {
          // Ignore non-URL values
        }
        continue;
      }

      if (trimmed !== "Portfolio project proof point.") {
        extraNotes.push(trimmed);
      }
    }

    if (!description && extraNotes.length > 0) {
      description = extraNotes.join(" ");
    } else if (description && extraNotes.length > 0) {
      description = `${description}\n${extraNotes.join("\n")}`;
    }

    const baseKey = normalizeTextKey(name) || `item-${idx}`;
    let id = `digest-${baseKey}`;
    if (usedIds.has(id)) id = `${id}-${idx}`;
    usedIds.add(id);

    projects.push({
      id,
      name,
      description,
      skills,
      metrics,
      ...(link ? { link } : {}),
    });
  }

  return projects.reverse();
}
