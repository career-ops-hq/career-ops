// Pure note-tag and status-mapping helpers shared by /api/internships
// and its unit tests. Kept in a plain .mjs module so `node --test` can
// import it directly without Next.js path aliases.

export const KNOWN_NOTE_TAG_KEYS = new Set([
  "track",
  "source",
  "requirements",
  "deadline",
  "workAuth",
  "gradEligibility",
  "resumeFile",
]);

/**
 * Status mapping: internship UI statuses -> canonical tracker states
 * @type {Record<string, string>}
 */
export const STATUS_TO_CANONICAL = {
  wishlist: "Evaluated",
  applied: "Applied",
  interviewing: "Interview",
  offered: "Offer",
  rejected: "Rejected",
  accepted: "Hired",
  closed: "Discarded",
  not_posted: "SKIP",
  unknown: "Evaluated",
};

/**
 * Reverse mapping: canonical tracker states -> internship UI statuses
 * @type {Record<string, string>}
 */
export const CANONICAL_TO_STATUS = {
  Evaluated: "wishlist",
  Applied: "applied",
  Responded: "applied",
  Interview: "interviewing",
  Offer: "offered",
  Hired: "accepted",
  Rejected: "rejected",
  Discarded: "closed",
  SKIP: "not_posted",
};

/**
 * Parse known extended fields from the Notes column.
 * Tags are "key:value" separated by " | ". Unrecognized segments (including
 * arbitrary "Key: value" text like "Posted: 3d ago") stay in `_plain` verbatim.
 *
 * @param {string} [notes]
 * @returns {Record<string, string>}
 */
export function parseNoteTags(notes = "") {
  const tags = {};
  if (!notes) {
    tags._plain = "";
    return tags;
  }
  const parts = String(notes).split(" | ");
  const plainParts = [];
  for (const part of parts) {
    const m = part.match(/^(\w+):(.+)$/);
    if (m && KNOWN_NOTE_TAG_KEYS.has(m[1])) {
      tags[m[1]] = m[2].trim();
    } else {
      plainParts.push(part);
    }
  }
  tags._plain = plainParts.join(" | ");
  return tags;
}

/**
 * Encode extended fields back into Notes tags, preserving `_plain` verbatim.
 *
 * @param {Record<string, string | undefined>} fields
 * @param {string} [plainNotes]
 * @returns {string}
 */
export function encodeNoteTags(fields = {}, plainNotes = "") {
  const parts = [];
  for (const [key, val] of Object.entries(fields)) {
    if (val) parts.push(`${key}:${val}`);
  }
  if (plainNotes) parts.push(plainNotes);
  return parts.join(" | ");
}
