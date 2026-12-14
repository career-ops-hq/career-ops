/**
 * diagnostics-domain.mjs — pure runtime support check mirroring lib/node-floor.mjs
 * (`^22.13.0 || >=23.4.0`, kept in parity by web/tests/lib/diagnostics-domain.test.mjs).
 */

export const NODE_MIN = "22.13.0";
export const NODE_MIN_23 = "23.4.0";
export const NODE_SUPPORT_RANGE = `^${NODE_MIN} || >=${NODE_MIN_23}`;

function parseCore(version) {
  return String(version).replace(/^v/i, "").split(/[-+]/, 1)[0].split(".").map(Number);
}

function compareCore(version, floor) {
  for (let i = 0; i < 3; i += 1) {
    const left = version[i] ?? 0;
    const right = floor[i] ?? 0;
    if (left !== right) return left > right ? 1 : -1;
  }
  return 0;
}

/**
 * Determine whether `version` satisfies web/package.json's `^22.13.0 || >=23.4.0`
 * and `lib/node-floor.mjs`'s pre-release boundary rules.
 *
 * @param {string} [version]
 * @returns {boolean}
 */
export function isNodeVersionSupported(version = process.version) {
  const clean = String(version ?? "").trim().replace(/^v/i, "");
  if (!clean) return false;
  const parsed = parseCore(clean);
  const [major, minor] = parsed;
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  const floor = parseCore(major === 23 ? NODE_MIN_23 : NODE_MIN);
  const order = compareCore(parsed, floor);
  if (clean.includes("-") && order <= 0) return false;
  return order >= 0;
}
