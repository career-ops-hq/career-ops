/**
 * seniority.mjs — the one seniority scale shared by the inbox (a posting's title)
 * and the profile (the level the candidate targets).
 *
 * Plain .mjs so profile-keywords.mjs and `node --test` can import it as is, and
 * inbox.ts re-exports it for the components. Keeping one table means a level
 * word added here ("intermediate", say) is recognised on both sides; two copies
 * would drift and the below-target warning would compare unlike scales.
 */

/** Ordered senior → junior; facet chips read top-down in this order. */
export const SENIORITY_ORDER = /** @type {const} */ (["lead", "staff", "senior", "mid", "junior", "intern"]);

/**
 * Explicit level words, checked in this order (first match wins). `mid` is last
 * so a title like "Junior/Mid Developer" keeps the meaning it had before `mid`
 * got its own words: the first named, more specific level.
 * @type {ReadonlyArray<readonly [typeof SENIORITY_ORDER[number], RegExp]>}
 */
export const SENIORITY_PATTERNS = [
  ["lead", /\b(head|vp|vice president|director|chief|manager|mgr|lead)\b/],
  ["staff", /\b(staff|principal|distinguished|fellow|architect)\b/],
  ["senior", /\b(senior|sr\.?|snr)\b/],
  ["junior", /\b(junior|jr\.?|jnr|entry|graduate|associate)\b/],
  ["intern", /\b(intern|internship|working student|apprentice)\b/],
  ["mid", /\b(mid|intermediate)\b/],
];

/**
 * The level a phrase names explicitly, or null. No guessing: a title with no
 * level word is left to the caller (the inbox treats a plain IC title as mid).
 * @param {string} phrase
 * @returns {typeof SENIORITY_ORDER[number] | null}
 */
export function explicitSeniority(phrase) {
  const t = ` ${String(phrase).toLowerCase()} `;
  for (const [level, re] of SENIORITY_PATTERNS) if (re.test(t)) return level;
  return null;
}
