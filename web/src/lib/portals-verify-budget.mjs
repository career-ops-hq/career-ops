import fs from "node:fs";
import { loadYaml } from "./core/yaml-document.mjs";

// How long GET /api/portals/verify lets verify-portals.mjs run (#8631).
//
// The sweep probes every enabled tracked_companies / job_boards entry through
// a pool of 6, so its runtime grows with portals.yml. A fixed 110 s limit
// killed every run once the file passed roughly 2,000 entries (2,700 entries
// took 2 min 18 s from the CLI), and since a cut-off sweep is reported as a
// failure rather than a partial list (#3809), the check could never finish.
//
// The budget is the old floor plus a per-entry allowance with several times
// the observed ~50 ms/entry of headroom (slow boards, retries), capped so a
// hung child is still killed.

export const VERIFY_FLOOR_MS = 110_000;
export const VERIFY_PER_ENTRY_MS = 250;
// Keep below the route's `maxDuration` (1200 s).
export const VERIFY_CAP_MS = 1_140_000;

/**
 * Number of entries verify-portals.mjs will probe: enabled tracked_companies
 * and job_boards, the same filter the core applies. Unreadable or invalid YAML
 * counts as 0 so the route falls back to the floor and lets the core report it.
 *
 * @param {string} file Absolute portals.yml path.
 * @returns {number}
 */
export function countVerifiableEntries(file) {
  let doc;
  try {
    doc = loadYaml(fs.readFileSync(file, "utf8"));
  } catch {
    return 0;
  }
  if (!doc || typeof doc !== "object") return 0;
  let n = 0;
  for (const key of ["tracked_companies", "job_boards"]) {
    const list = doc[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) if (entry && typeof entry === "object" && entry.enabled !== false) n++;
  }
  return n;
}

/**
 * Child-process timeout for a sweep over `entries` portals.
 *
 * @param {number} entries
 * @returns {number} milliseconds
 */
export function verifyTimeoutMs(entries) {
  const n = Number.isFinite(entries) && entries > 0 ? Math.floor(entries) : 0;
  return Math.min(VERIFY_CAP_MS, Math.max(VERIFY_FLOOR_MS, n * VERIFY_PER_ENTRY_MS));
}
