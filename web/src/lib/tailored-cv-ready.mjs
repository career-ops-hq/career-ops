import { companySlug } from "./company-slug.mjs";
import { keysHeldByOtherCompanies, matchesTailoredCv, namesOtherReport, preferredCompanyMatches } from "./apply/cv-match.mjs";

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
 * `otherCompanies` are the tracker's companies: a legacy slug that one of them
 * answers to now is that company's file, not this one's pre-fold CV.
 *
 * @param {{ indexStatus?: "found" | "rejected" | "not-found" | "invalid", filenames?: string[], company?: string, reportNumber?: string | number | null, otherCompanies?: string[] }} input
 * @returns {boolean}
 */
export function tailoredCvOnDisk({ indexStatus = "not-found", filenames = [], company = "", reportNumber = null, otherCompanies = [] } = {}) {
  if (indexStatus === "found") return true;
  if (indexStatus === "rejected") return false;
  const key = companySlug(company);
  if (!key?.slug) return false;
  const candidates = [];
  for (const name of filenames) {
    if (typeof name !== "string") continue;
    const lower = name.toLowerCase();
    if (namesOtherReport(lower, reportNumber)) continue;
    candidates.push(lower);
  }
  // Folded slug first across every candidate, legacy slugs only as a fallback.
  const otherKeys = keysHeldByOtherCompanies(otherCompanies, key.keys[0]);
  return preferredCompanyMatches(matchesTailoredCv, candidates, key.keys, { otherKeys }).length > 0;
}

export function reportApplyPdfReady(indexStatus) {
  return indexStatus === "found";
}
