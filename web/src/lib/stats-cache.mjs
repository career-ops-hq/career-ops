// Cache for the /api/stats route (#8396): the route used to spawn stats.mjs
// on EVERY request, and stats.mjs re-reads the whole scan history each time
// (~2.4 s per request on a 105 MB history). The payload only changes when one
// of stats.mjs's input files does, so the parsed body is kept in memory,
// keyed on the mtime/size/ctime stamp of every file computeAllStats() reads.
// A spawn or parse failure is never cached (compute returns null), so a
// transient error does not pin the card to "unavailable".
import fs from "node:fs";
import path from "node:path";

// The files computeAllStats() reads, relative to the data root — except the
// tracker (and status-log.tsv beside it), whose path resolves through the
// core's path-resolver the same way stats.mjs resolves it.
export const STATS_DEP_FILES = [
  path.join("data", "scan-history.tsv"),
  path.join("data", "follow-ups.md"),
  path.join("data", "scan-runs.tsv"),
  path.join("data", "portal-health.tsv"),
  "portals.yml",
];

function stamp(st) {
  return `${st.mtimeNs}:${st.size}:${st.ctimeNs}`;
}

// A dependency that is missing stays a stable stamp; appearing later is a
// different stamp, so the stats are recomputed (same rule as
// lib/stat-file-cache.mjs).
function fileStamp(file) {
  try {
    return stamp(fs.statSync(file, { bigint: true }));
  } catch (err) {
    if (err && err.code) return `err:${err.code}`;
    throw err;
  }
}

/**
 * The cache key for one /api/stats payload: the stamps of every input file.
 * `trackerFile` is the resolved tracker path; status-log.tsv sits beside it.
 *
 * @param {string} root - data root (careerOpsRoot())
 * @param {string} trackerFile - resolved tracker path
 * @returns {string}
 */
export function statsDepsToken(root, trackerFile) {
  const files = [...STATS_DEP_FILES.map((f) => path.join(root, f)), trackerFile, path.join(path.dirname(trackerFile), "status-log.tsv")];
  return files.map(fileStamp).join("\n");
}

/**
 * One cached payload keyed by statsDepsToken(). A null token disables caching
 * (never read, never written) so an unresolvable dependency path recomputes
 * instead of caching against a guessed key. A null compute result (spawn or
 * parse failure) is never cached.
 */
export function createStatsRouteCache() {
  let cache = null;
  return {
    /**
     * @param {string | null} token
     * @param {() => Promise<unknown | null>} compute
     * @returns {Promise<unknown>}
     */
    async get(token, compute) {
      if (token !== null && cache && cache.token === token) return cache.body;
      const body = await compute();
      if (token !== null && body !== null && body !== undefined) cache = { token, body };
      return body;
    },
  };
}
