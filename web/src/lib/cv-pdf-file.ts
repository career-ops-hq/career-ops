import fs from "node:fs";
import path from "node:path";
import { styledCvNames } from "@/lib/apply/ats-pdf.mjs";
import { reportNumbersForCompany, resolveTailoredCv, trackerApplications } from "@/lib/apply/cv";
import { keysHeldByOtherCompanies, matchesCompanyKeys, matchesTailoredCv, namesOtherReport, preferFoldedSlug, sortNewestFirst } from "@/lib/apply/cv-match.mjs";
import { artifactWorkspaceRoot, isRegularContainedFile, pdfPathStatusForReport } from "@/lib/career-ops";
import { companySlug } from "@/lib/company-slug.mjs";
import { TAILORED_CV_MISSING } from "@/lib/tailored-cv-ready.mjs";

export type CvPdfSelectors = {
  n: string;
  company: string;
  application: string;
  kind: "cv" | "cover";
};

export type LocatedCvPdf = { file: string } | { status: number; message: string };

export async function locateTailoredPdf(query: CvPdfSelectors): Promise<LocatedCvPdf> {
  const n = query.n.trim();
  const company = query.company.trim();
  const application = query.application.trim();
  const kind = query.kind === "cover" ? "cover" : "cv";

  if (kind === "cover" && !n) {
    return { status: 404, message: "indexed cover letter is unavailable" };
  }

  if (n) {
    if (!/^\d+$/.test(n)) return { status: 400, message: "invalid report number" };
    const exact = await pdfPathStatusForReport(n, kind);
    if (exact.status === "found") return { file: exact.path };
    if (exact.status === "rejected" || kind === "cover") {
      return {
        status: 404,
        message: kind === "cover" ? "indexed cover letter is unavailable" : "indexed tailored CV is unavailable",
      };
    }
  }

  if (application) {
    const exact = await resolveTailoredCv(undefined, application);
    if (exact) return { file: exact };
  }

  if (!company) return { status: 400, message: "company required" };
  const key = companySlug(company);
  if (!key) return { status: 404, message: TAILORED_CV_MISSING };
  const { keys } = key;
  const dir = path.join(artifactWorkspaceRoot(), "output");

  let files: string[];
  try {
    const listed = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith(".pdf"));
    // Company eligibility first (folded slug or a legacy fallback; a legacy slug
    // that another tracker company answers to now is that company's), then the
    // other-report and containment filters, and only then the folded-slug
    // preference: preferring first can keep only another report's folded file
    // and 404 while this report's legacy-named CV is right there. Original
    // names are kept, so case-distinct files both reach the newest-first pick.
    // Read outside the missing-output catch: an unreadable tracker must not be
    // reported as a missing CV, and it must not throw past this point either.
    // null (unreadable) turns the ambiguous legacy fallback off rather than
    // silently dropping the cross-company reservation.
    const apps = trackerApplications();
    const otherKeys = keysHeldByOtherCompanies((apps ?? []).map((a) => a.company ?? ""), keys[0]);
    const reportNumbers = apps ? reportNumbersForCompany(company, apps) : null;
    const companyEligible = listed.filter((f) => matchesCompanyKeys(matchesTailoredCv, f.toLowerCase(), keys, {
      otherKeys,
      reportNumbers,
      trackerKnown: apps !== null,
    }));
    const eligible = styledCvNames(companyEligible
      // A report with no indexed CV must not be served another report's
      // numbered CV for the same company (report 81 was shown 080-acme-cv-...).
      .filter((f) => !namesOtherReport(f.toLowerCase(), n))
      // sortNewestFirst already drops directories and files that vanish under
      // it, but not a symlink PLACED in output/ that resolves elsewhere: that
      // one stats as a regular file and would be served. The realpath check is
      // the same one the indexed path above applies.
      .filter((f) => isRegularContainedFile(path.join(dir, f), dir)));
    files = preferFoldedSlug(matchesTailoredCv, eligible, keys[0]);
  } catch {
    return { status: 404, message: TAILORED_CV_MISSING };
  }
  if (!files.length) return { status: 404, message: TAILORED_CV_MISSING };

  const sorted = sortNewestFirst(dir, files);
  if (!sorted.length) return { status: 404, message: TAILORED_CV_MISSING };
  return { file: path.join(dir, sorted[0]) };
}
