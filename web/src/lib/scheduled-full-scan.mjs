import path from "node:path";

// Mirrors of the engine's SOURCES keys and of the KNOWN_ATS_VENDORS names it
// has no directory for; a parity test holds them equal. `--vendors` takes only
// the first set here (no --history-seeds), `--skip-vendors` takes both.
export const SWEEP_VENDORS = ["greenhouse", "lever", "ashby", "workday", "icims", "bamboohr", "paylocity", "join", "workable"];
export const HISTORY_ONLY_VENDORS = [
  "successfactors", "dayforce", "ultipro", "taleo", "hibob", "smartrecruiters",
  "csod", "hirehive", "talentlink", "oraclecloud", "adp-workforcenow", "applicantpro",
  "breezy", "comeet", "gem", "homerun", "jazzhr", "jobvite",
  "keka", "mokahr", "personio", "pinpoint", "polymer", "prevueaps",
  "recruitee", "rippling", "schoolspring", "taleez", "teamtailor", "trakstar",
  "turbohire", "applitrack", "avature", "careerpuck", "clearcompany", "deel",
  "dover", "kula", "manatal", "notion", "softgarden", "collage",
  "darwinbox", "eightfold", "hiringroom", "inhire", "inrecruiting", "paycom",
  "peopleforce", "velorahr", "zoho-recruit", "varbi", "adp-myjobs",
];

function cleanVendorList(value, label, accepted) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`Invalid ${label}.`);
  const names = [...new Set(value.map((item) => item.trim().toLowerCase()))].filter(Boolean);
  if (names.length > 20 || names.some((name) => !accepted.includes(name))) throw new Error(`Invalid ${label}.`);
  return names;
}

/**
 * Options of the full-board engine that the reverse-ATS sweep needs: a vendor
 * allow or skip list, Playwright liveness on matches, and a dated markdown
 * digest under the data root. A job with `fullScan` scans every source the
 * engine knows with no per-source cap, unless `vendors` narrows it.
 *
 * @param {unknown} raw the request's `fullScan` value
 * @param {object | undefined} base the stored value, kept when the request omits it
 */
export function cleanFullScan(raw, base) {
  if (raw === undefined) return base;
  if (raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid full scan options.");
  const vendors = raw.vendors === undefined ? [] : cleanVendorList(raw.vendors, "vendor list", SWEEP_VENDORS);
  const skipVendors = raw.skipVendors === undefined ? [] : cleanVendorList(raw.skipVendors, "skipped vendor list", [...SWEEP_VENDORS, ...HISTORY_ONLY_VENDORS]);
  // The engine exits with an error when the skip list removes every source.
  if ((vendors.length ? vendors : SWEEP_VENDORS).every((name) => skipVendors.includes(name))) {
    throw new Error("No vendor left to scan.");
  }
  return {
    ...(vendors.length ? { vendors } : {}),
    ...(skipVendors.length ? { skipVendors } : {}),
    liveness: raw.liveness === true,
    report: raw.report === true,
  };
}

/**
 * Where a job's markdown digests go; the engine writes `<job id>/<date>.md` there.
 * Under data/, which git ignores and the updater never touches.
 */
export const FULL_SCAN_REPORT_DIR = path.join("data", "reverse-ats-digests");

/**
 * scan-ats-full.mjs flags for a job's `fullScan` options. Empty when the job
 * has none, so the caller keeps its --ats and --limit.
 */
export function fullScanArgs(job, root) {
  const fullScan = job.fullScan;
  if (!fullScan || job.engine === "portals") return [];
  return [
    ...(fullScan.vendors?.length ? ["--vendors", fullScan.vendors.join(",")] : []),
    ...(fullScan.skipVendors?.length ? ["--skip-vendors", fullScan.skipVendors.join(",")] : []),
    ...(fullScan.liveness ? ["--liveness"] : []),
    ...(fullScan.report && root ? ["--md-out", path.join(root, FULL_SCAN_REPORT_DIR, path.basename(job.id || ""))] : []),
  ];
}
