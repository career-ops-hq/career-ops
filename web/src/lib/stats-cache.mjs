// Cache for the /api/stats route (#8396): the route used to spawn stats.mjs
// on EVERY request, and stats.mjs re-reads the whole scan history each time
// (~2.4 s per request on a 105 MB history). The payload only changes when one
// of stats.mjs's input files does, so the parsed body is kept in memory,
// keyed on the mtime/size/ctime stamp of every file computeAllStats() reads.
// A spawn or parse failure is never cached (compute returns null), so a
// transient error does not pin the card to "unavailable".
import fs from "node:fs";
import path from "node:path";
import { getProfilePath } from "./core/profile-path.mjs";

// The files computeAllStats() reads, relative to the data root — except the
// tracker (and status-log.tsv beside it), whose path resolves through the
// core's path-resolver the same way stats.mjs resolves it.
// The calendar day where the user is, as lib/local-today.mjs: stats.mjs stamps
// generatedAt with it and its follow-up counts depend on it, so the payload
// must not outlive the day it was computed on.
function localDay(now) {
  const p = (n, width = 2) => String(n).padStart(width, "0");
  return `${p(now.getFullYear(), 4)}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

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
 * The profile (follow-up cadence and the follow_ups.enabled switch live there)
 * is stamped too, at the path the route hands the child as CAREER_OPS_PROFILE,
 * and so is the local day. `codeFiles` are checkout files the payload is
 * computed from (stats.mjs itself, templates/states.yml): replacing either under
 * a running server must not keep serving the old payload.
 *
 * @param {string} root - data root (careerOpsRoot())
 * @param {string} trackerFile - resolved tracker path
 * @param {{ profileFile?: string, now?: Date, codeFiles?: string[] }} [opts]
 * @returns {string}
 */
export function statsDepsToken(root, trackerFile, { profileFile = getProfilePath(root), now = new Date(), codeFiles = [] } = {}) {
  const files = [...STATS_DEP_FILES.map((f) => path.join(root, f)), trackerFile, path.join(path.dirname(trackerFile), "status-log.tsv"), profileFile, ...codeFiles];
  return `${localDay(now)}\n${files.map(fileStamp).join("\n")}`;
}

const LOCAL_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\b[^'"`;]*?from\s*['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)|(?:^|\n)\s*import\s*['"](\.[^'"]+)['"]/g;

function walkLocalImports(entry) {
  const stamps = new Map();
  const queue = [path.resolve(entry)];
  while (queue.length > 0) {
    const file = queue.pop();
    if (stamps.has(file)) continue;
    // Stamp before reading: an edit after this point changes the stamp we keep,
    // so the closure is walked again. A file we cannot read stays in the list
    // with its error stamp, so restoring it is noticed too.
    stamps.set(file, fileStamp(file));
    let source;
    try {
      source = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const match of source.matchAll(LOCAL_IMPORT_RE)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec) queue.push(path.resolve(path.dirname(file), spec));
    }
  }
  const files = [...stamps.keys()].sort();
  return { files, stamps: files.map((f) => stamps.get(f)).join("\n") };
}

const importClosures = new Map();

/**
 * Every local (relative) module `entry` loads, itself included, found by
 * reading its import statements. The list is remembered until one of its files
 * changes, then walked again, so an added import is picked up without a restart
 * and a request costs stats, not reads.
 *
 * @param {string} entry - absolute path of the script
 * @returns {string[]}
 */
export function localImportClosure(entry) {
  const key = path.resolve(entry);
  const known = importClosures.get(key);
  if (known && known.files.map(fileStamp).join("\n") === known.stamps) return known.files;
  const walked = walkLocalImports(key);
  importClosures.set(key, walked);
  return walked.files;
}

/**
 * One cached payload keyed by statsDepsToken(). A null token disables caching
 * (never read, never written) so an unresolvable dependency path recomputes
 * instead of caching against a guessed key. A null compute result (spawn or
 * parse failure) is never cached.
 */
export function createStatsRouteCache() {
  let cache = null;
  // The compute in flight, shared by every caller that arrives with the same
  // token so a burst of misses spawns stats.mjs once.
  let pending = null;
  return {
    /**
     * @param {string | null} token
     * @param {() => Promise<unknown | null>} compute
     * @returns {Promise<unknown>}
     */
    async get(token, compute) {
      if (token !== null && cache && cache.token === token) return cache.body;
      if (token !== null && pending && pending.token === token) return pending.promise;
      const promise = (async () => {
        const body = await compute();
        if (token !== null && body !== null && body !== undefined) cache = { token, body };
        return body;
      })();
      if (token === null) return promise;
      const slot = { token, promise };
      pending = slot;
      try {
        return await promise;
      } finally {
        if (pending === slot) pending = null;
      }
    },
  };
}
