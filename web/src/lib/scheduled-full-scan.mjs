import path from "node:path";

const VENDOR_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function cleanVendorList(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`Invalid ${label}.`);
  const names = [...new Set(value.map((item) => item.trim().toLowerCase()))].filter(Boolean);
  if (names.length > 20 || names.some((name) => !VENDOR_RE.test(name))) throw new Error(`Invalid ${label}.`);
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
  const vendors = raw.vendors === undefined ? [] : cleanVendorList(raw.vendors, "vendor list");
  const skipVendors = raw.skipVendors === undefined ? [] : cleanVendorList(raw.skipVendors, "skipped vendor list");
  return {
    ...(vendors.length ? { vendors } : {}),
    ...(skipVendors.length ? { skipVendors } : {}),
    liveness: raw.liveness === true,
    report: raw.report === true,
  };
}

/** Where a job's markdown digests go; the engine writes `<date>.md` there. */
export const FULL_SCAN_REPORT_DIR = "reverse-ats-digests";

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
    ...(fullScan.report && root ? ["--md-out", path.join(root, FULL_SCAN_REPORT_DIR)] : []),
  ];
}
