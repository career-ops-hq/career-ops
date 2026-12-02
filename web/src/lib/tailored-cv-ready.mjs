import { companySlug } from "./company-slug.mjs";
import { matchesCompanyKeys, matchesTailoredCv, namesOtherReport } from "./apply/cv-match.mjs";

/** Plain-text body for a CV download that has nothing to serve. */
export const TAILORED_CV_MISSING =
  "No tailored CV file for this offer. On the report, choose Generate tailored CV.";

/**
 * A View link is honest only when a file is on disk: the pdf index found one,
 * or output/ has a cv-* file whose name matches this company. A tracker check
 * mark is not a file and is not an input here.
 *
 * indexStatus is pdfPathStatusForReport's status. A rejected index row makes
 * /api/cv-pdf answer 404 without trying names, so the view link stays off.
 * Only a report with no usable index row falls back to the filename match.
 * That match can open a file. It is not the PDF Apply attaches. A numbered
 * name for a different report is that report's CV, never this one's.
 *
 * @param {{ indexStatus?: "found" | "rejected" | "not-found" | "invalid", filenames?: string[], company?: string, reportNumber?: string | number | null }} input
 * @returns {boolean}
 */
export function tailoredCvOnDisk({ indexStatus = "not-found", filenames = [], company = "", reportNumber = null } = {}) {
  if (indexStatus === "found") return true;
  if (indexStatus === "rejected") return false;
  const key = companySlug(company);
  if (!key?.slug) return false;
  for (const name of filenames) {
    if (typeof name !== "string") continue;
    const lower = name.toLowerCase();
    if (namesOtherReport(lower, reportNumber)) continue;
    if (matchesCompanyKeys(matchesTailoredCv, lower, key.keys)) return true;
  }
  return false;
}

export function reportApplyPdfReady(indexStatus) {
  return indexStatus === "found";
}
