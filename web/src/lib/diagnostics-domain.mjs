/**
 * diagnostics-domain.mjs — pure runtime support check matching web/package.json
 * engines.node (`^22.13.0 || >=23.4.0`).
 */

export const NODE_SUPPORT_RANGE = "^22.13.0 || >=23.4.0";

/**
 * Determine whether `version` satisfies web/package.json's `^22.13.0 || >=23.4.0`.
 *
 * @param {string} [version]
 * @returns {boolean}
 */
export function isNodeVersionSupported(version = process.version) {
  const clean = String(version || "").trim().replace(/^v/i, "");
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(clean);
  if (!match) return false;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  if (major === 22) return minor >= 13;
  if (major === 23) return minor >= 4;
  return major > 23;
}
