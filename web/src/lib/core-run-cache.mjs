import fs from "node:fs";
import path from "node:path";
import { resolveTrackerPath } from "./core/tracker-files.mjs";
import { getProfilePath } from "./core/profile-path.mjs";

// Read-only core runs (doctor.mjs, stats.mjs, followup-cadence.mjs, ...) cost a
// Node child each, 50-500ms, and the same verdict is asked for on every page
// that shows it. This keeps the last answer per route while the user-layer
// files it can depend on are unchanged, so moving between pages does not spawn
// the same script again.
//
// The core stays the only calculator: the cache stores what the script
// printed, never a value computed here. A cached answer is dropped when:
//   - any watched file or folder changes (mtime, size, ctime), which includes a
//     status change through /api/status (it rewrites the tracker) and, when the
//     caller lists it, the core script itself (an update replaces it);
//   - the local day changes (cadence and staleness verdicts are day-based);
//   - it is older than the TTL, which bounds anything not watched, such as a
//     report edited in place.
// Concurrent calls for the same key share one run. A failed run is not cached.

function stamp(file) {
  try {
    const st = fs.statSync(file, { bigint: true });
    return `${st.mtimeNs}:${st.size}:${st.ctimeNs}`;
  } catch (err) {
    if (err && err.code === "ENOENT") return "missing";
    return `err:${err && err.code}`;
  }
}

function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * The user-layer files and folders a read-only core verdict can depend on.
 * Folders are watched for entries added or removed (a new report, a new mode file).
 * @param {string} root Absolute data root.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function dataRootDeps(root, env = process.env) {
  let tracker;
  try {
    tracker = resolveTrackerPath(root);
  } catch {
    tracker = path.join(root, "data", "applications.md");
  }
  // An unresolvable profile path adds no file of its own: the config/ folder
  // below is still watched, and a script that cannot find it fails uncached.
  let profile = null;
  try {
    profile = getProfilePath(root, { env });
  } catch {
    /* watched through config/ */
  }
  const files = [
    tracker,
    path.join(path.dirname(tracker), "follow-ups.md"),
    path.join(path.dirname(tracker), "scan-history.tsv"),
    path.join(path.dirname(tracker), "pipeline.md"),
    // Appended to in place, which leaves the data/ folder's mtime unchanged.
    path.join(root, "data", "scan-runs.tsv"),
    path.join(root, "data", "portal-health.tsv"),
    path.join(root, "data", "active-interviews.md"),
    path.join(path.dirname(tracker), "status-log.tsv"),
    ...(env.CAREER_OPS_FOLLOWUPS ? [path.resolve(env.CAREER_OPS_FOLLOWUPS)] : []),
    ...(profile ? [profile] : []),
    path.join(root, "cv.md"),
    path.join(root, "portals.yml"),
    path.join(root, "modes", "_profile.md"),
    path.join(root, "data"),
    path.join(root, "reports"),
    path.join(root, "config"),
    path.join(root, "modes"),
    root,
  ];
  return [...new Set(files)];
}

/**
 * @param {{ ttlMs?: number, now?: () => number }} [opts]
 */
export function createRunCache({ ttlMs = 60_000, now = Date.now } = {}) {
  /** @type {Map<string, { token: string, at: number, value: unknown }>} */
  const slots = new Map();
  /** @type {Map<string, { token: string, promise: Promise<unknown> }>} */
  const inflight = new Map();

  const tokenFor = (deps) => `${localDay(now())}\n${deps.map(stamp).join("\n")}`;

  /**
   * @template T
   * @param {string} key
   * @param {string[]} deps
   * @param {() => Promise<T>} run
   * @param {{ cacheIf?: (value: T) => boolean, ttlMs?: number }} [opts] cacheIf: false leaves the value uncached (a failed or unavailable run). ttlMs: a longer bound for a caller whose deps list every input its script reads.
   * @returns {Promise<T>}
   */
  function get(key, deps, run, { cacheIf = () => true, ttlMs: keyTtlMs = ttlMs } = {}) {
    const token = tokenFor(deps);
    const hit = slots.get(key);
    if (hit && hit.token === token && now() - hit.at < keyTtlMs) return Promise.resolve(/** @type {T} */ (hit.value));
    const pending = inflight.get(key);
    if (pending && pending.token === token) return /** @type {Promise<T>} */ (pending.promise);
    const startedAt = now();
    const promise = Promise.resolve()
      .then(run)
      .then((value) => {
        // A file that moved during the run may not be in what it printed: keep
        // the answer for this caller only, and run again next time.
        if (cacheIf(value) && tokenFor(deps) === token) slots.set(key, { token, at: startedAt, value });
        else slots.delete(key);
        return value;
      })
      .finally(() => {
        if (inflight.get(key)?.promise === promise) inflight.delete(key);
      });
    inflight.set(key, { token, promise });
    return promise;
  }

  return { get, clear: () => slots.clear() };
}

// One cache for the web process. Keys name the route and its arguments.
// Held on globalThis because Next bundles each route (and instrumentation.ts)
// separately, and each bundle gets its own copy of this module: a module-level
// cache would be one per route, so the startup warm-up (lib/server-warmup.ts)
// would fill a cache no page reads.
const GLOBAL_KEY = Symbol.for("career-ops.web.coreRunCache");
/** @type {ReturnType<typeof createRunCache>} */
export const coreRunCache = /** @type {any} */ (globalThis)[GLOBAL_KEY] ??= createRunCache();
