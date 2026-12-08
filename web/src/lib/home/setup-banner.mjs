/** localStorage key for a dismissed setup banner. */
export const SETUP_BANNER_KEY = "career-ops:setup-banner";

/**
 * Fingerprint of the files doctor still wants. Order does not matter.
 * A later missing file produces a different key, so the banner returns.
 *
 * @param {string[] | null | undefined} missing
 * @returns {string}
 */
export function setupBannerDismissKey(missing) {
  const keys = Array.isArray(missing) ? missing.map((item) => String(item)) : [];
  return keys.slice().sort().join("\n");
}

/**
 * @param {string | null | undefined} stored
 * @param {string[] | null | undefined} missing
 * @returns {boolean}
 */
export function bannerStaysDismissed(stored, missing) {
  if (typeof stored !== "string" || stored.length === 0) return false;
  return stored === setupBannerDismissKey(missing);
}

/** @param {{ missing: string[], unpersonalized?: { path: string, reason: string }[] }} doctor */
// A YAML prerequisite doctor lists in `unpersonalized` still needs setup,
// whatever the reason (no settings, or still the example's sample profile).
// Matched by path, so a new doctor reason can't drop out of the banner.
const SETUP_YAML = new Set(["config/profile.yml", "portals.yml"]);

export function setupPaths(doctor) {
  const unsetYaml = (doctor.unpersonalized ?? [])
    .filter(entry => SETUP_YAML.has(entry.path))
    .map(entry => entry.path);
  return [...new Set([...doctor.missing, ...unsetYaml])];
}
