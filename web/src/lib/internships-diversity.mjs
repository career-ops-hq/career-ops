// Pure company diversity and active-status rules for the internships board.
// Kept in a browser-safe .mjs module (no Node builtins) so UI components
// can import it directly and `node --test` can unit-test it without DOM/FS.

import { normalizeTextKey } from "./core/normalize-text-key.mjs";

export const ACTIVE_INTERNSHIP_STATUSES = new Set([
  "wishlist",
  "applied",
  "interviewing",
  "offered",
  "unknown",
  "not_posted",
]);

/**
 * Normalize a company name using the repo's Unicode-safe matching key
 * (mirror of tracker-utils.mjs `normalizeCompany`).
 *
 * @param {string} [company]
 * @returns {string}
 */
export function normalizeCompanyName(company) {
  return normalizeTextKey(company);
}

/**
 * Return true if `status` represents an in-flight (non-terminal) application.
 * Terminal statuses (`rejected`, `closed`, `accepted`) return false.
 *
 * @param {string} [status]
 * @returns {boolean}
 */
export function isActiveInternshipStatus(status) {
  return ACTIVE_INTERNSHIP_STATUSES.has(status);
}

/**
 * Group active applications by normalized company name and compute diversity
 * summary metrics and duplicate-company warnings (preserving a display name).
 *
 * @param {Array<{company?: string, status?: string}>} [internships]
 * @returns {{
 *   uniqueCompanies: number,
 *   totalActive: number,
 *   diversityRatio: number,
 *   diversityPct: number,
 *   duplicateCompanies: Array<{name: string, count: number}>,
 *   duplicateCompanyNames: Set<string>,
 * }}
 */
export function computeCompanyDiversity(internships = []) {
  const list = Array.isArray(internships) ? internships : [];
  const companyCounts = new Map();
  const displayNames = new Map();

  for (const item of list) {
    if (!isActiveInternshipStatus(item?.status)) continue;
    const key = normalizeCompanyName(item?.company);
    if (!key) continue;
    if (!displayNames.has(key)) {
      displayNames.set(key, String(item?.company ?? "").trim());
    }
    companyCounts.set(key, (companyCounts.get(key) ?? 0) + 1);
  }

  const duplicateEntries = [...companyCounts.entries()].filter(([, count]) => count > 1);
  const duplicateCompanies = duplicateEntries.map(([key, count]) => ({
    name: displayNames.get(key) ?? key,
    count,
  }));

  const uniqueCompanies = companyCounts.size;
  const totalActive = [...companyCounts.values()].reduce((a, b) => a + b, 0);
  const diversityRatio = totalActive > 0 ? uniqueCompanies / totalActive : 0;
  const diversityPct = totalActive > 0 ? Math.round(diversityRatio * 100) : 0;

  return {
    uniqueCompanies,
    totalActive,
    diversityRatio,
    diversityPct,
    duplicateCompanies,
    duplicateCompanyNames: new Set(duplicateEntries.map(([key]) => key)),
  };
}
