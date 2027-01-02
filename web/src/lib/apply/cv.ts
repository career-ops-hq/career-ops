import fs from "node:fs";
import path from "node:path";
import { loadYaml } from "@/lib/core/yaml-document.mjs";
import { careerOpsRoot, findApplication, isRegularContainedFile, pdfPathStatusForReport, readApplications, readReport } from "@/lib/career-ops";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { companySlug } from "@/lib/company-slug.mjs";
import { reportNumberFor } from "@/lib/apply-checklist.mjs";
import { reportNumberFromCell } from "./cv-selection.mjs";
import { keysHeldByOtherCompanies, matchesCompanyKeys, matchesTailoredCv, preferFoldedSlug, sortNewestFirst } from "./cv-match.mjs";
import { cvsSpanRoles, isHiddenEmployer, reportsByFile } from "./cv-roles.mjs";
import { styledCvNames } from "./ats-pdf.mjs";
import { cvUploadName } from "./upload-name.mjs";
import { resolvePdfIndexPath } from "@/lib/core/pdf-index";

/** A company's slugs, its tracked reports, and the reports of other companies. */
type CompanyReports = { keys: string[]; trackedReports: Set<number> | null; otherReports: Set<number> };

/**
 * Locate the tailored CV PDF for an application. When the tracker application
 * number is known, the report number is reportNumberFor, the same helper the
 * report page uses, and the report -> PDF manifest (via pdfPathStatusForReport,
 * the same resolver /api/cv-pdf uses for its own "n" lookups) is authoritative,
 * so an older role cannot accidentally receive the company's newest CV. Company
 * matching remains as a fallback for manually pasted URLs. Returns an absolute
 * path or null.
 *
 * `accept` sees every usable CV for the company before the newest is picked,
 * and can refuse them all. Only resolveSessionCv() passes it.
 */
export async function resolveTailoredCv(
  company?: string,
  applicationNumber?: string,
  accept: (names: string[], company: CompanyReports) => boolean | Promise<boolean> = () => true,
): Promise<string | null> {
  const root = careerOpsRoot();
  if (applicationNumber?.trim()) {
    const id = applicationNumber.trim();
    const app = findApplication(id);
    const report = readReport(id);
    const reportNumber = reportNumberFor(id, app, report?.file ?? null);
    if (!reportNumber) return null;
    const result = await pdfPathStatusForReport(String(reportNumber));
    return result.status === "found" ? result.path : null;
  }

  const c = (company ?? "").trim();
  if (!c) return null;
  const dir = path.join(root, "output");
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".pdf"));
  } catch {
    return null;
  }
  // No usable key means this company cannot be identified from a filename, so
  // find nothing. The old empty-string slug was a substring of every name in
  // output/, which resolved the newest unrelated CV instead (#2352).
  const key = companySlug(c);
  if (!key) return null;
  const { keys } = key;
  // `key.first` is deliberately NOT used as a fallback: matching a company by
  // its first token alone made "Acme" resolve an unrelated "Acme Bank" file,
  // and matchesTailoredCv already requires the cv- prefix AND a token boundary.
  // Company eligibility first (folded slug or a legacy fallback; a legacy slug
  // that another tracker company answers to now is that company's, so it is not
  // tried), then the styled-file filter, and only then the folded-slug
  // preference: preferring first can keep only a file styledCvNames drops and
  // resolve nothing while a usable legacy-named CV is right there. Original
  // names are kept, so case-distinct files both reach the newest-first pick.
  const apps = trackerApplications();
  const otherKeys = keysHeldByOtherCompanies((apps ?? []).map((a) => a.company ?? ""), keys[0]);
  // Computed once, not per file: the helper scans every tracker row and folds
  // each company name.
  const reportNumbers = apps ? reportNumbersForCompany(c, apps) : null;
  const companyEligible = files
    .filter((f) => matchesCompanyKeys(matchesTailoredCv, f.toLowerCase(), keys, {
      otherKeys,
      reportNumbers,
      trackerKnown: apps !== null,
    }))
    // A directory or a symlink placed in output/ is not a CV. Dropped before the
    // preference, so it cannot hide the usable file beside it.
    .filter((f) => isRegularContainedFile(path.join(dir, f), dir));
  const usable = styledCvNames(companyEligible);
  const otherReports = new Set<number>();
  for (const app of apps ?? []) {
    const n = reportNumberFromCell(app.report);
    if (n != null && !reportNumbers?.has(n)) otherReports.add(n);
  }
  if (!(await accept(usable, { keys, trackedReports: reportNumbers, otherReports }))) return null;
  const matches = preferFoldedSlug(matchesTailoredCv, usable, keys[0]);
  if (!matches.length) return null;
  const sorted = sortNewestFirst(dir, matches);
  if (!sorted.length) return null;
  return path.join(dir, sorted[0]);
}

/**
 * The tracker's applications, or null when the tracker cannot be read.
 *
 * The company-only CV lookup never read the tracker before the reservation rule
 * needed it, so an unreadable tracker (a directory at data/applications.md, a
 * permission error) must not turn a CV that IS on disk into "no CV". ENOENT is
 * already an empty list inside readApplications. Every other failure comes back
 * as null — distinct from "no applications" — so callers can keep serving the
 * CV while refusing the ambiguous legacy fallback they can no longer check.
 *
 * @returns {ReturnType<typeof readApplications> | null}
 */
export function trackerApplications(): ReturnType<typeof readApplications> | null {
  try {
    return readApplications();
  } catch (err) {
    // Surface it: the pre-fold fallback is off for this lookup, and a silent
    // skip is how the cross-company reservation quietly stops working.
    console.warn(`career-ops web: tracker could not be read (${err instanceof Error ? err.message : String(err)}); pre-fold CV names will not be matched`);
    return null;
  }
}

/**
 * The report numbers the tracker links to this company's rows, or null when it
 * links none.
 *
 * A legacy slug is ambiguous by construction: "zo" is both Zoë's pre-fold slug
 * and Zo's own name. The report number in a standard filename is the tie-break,
 * so a legacy slug may only claim a report this company actually has. Null
 * (nothing linked) leaves the slug test alone rather than refusing everything.
 *
 * @param {string} companyName
 * @param {{ company?: string, report?: string }[]} [apps]
 * @returns {Set<number> | null}
 */
export function reportNumbersForCompany(companyName: string, apps: { company?: string; report?: string }[] | null = trackerApplications()): Set<number> | null {
  if (!apps) return null;
  const want = companySlug(companyName)?.slug;
  if (!want) return null;
  const numbers = new Set<number>();
  for (const app of apps) {
    if (companySlug(app.company ?? "")?.slug !== want) continue;
    const n = reportNumberFromCell(app.report);
    if (n != null) numbers.add(n);
  }
  return numbers.size ? numbers : null;
}

/**
 * The tailored CV for one apply session, resolved once for both halves of it.
 *
 * /api/apply/fill uploads this PDF and /api/apply/prefill drafts the answers
 * typed into the same form, so the two must agree on which document this
 * application is. They disagreed while prefill resolved nothing at all and sent
 * the planner to master cv.md: bullets are reselected per offer, role framing is
 * rewritten toward the employer's domain, and engagements are regrouped, so the
 * reviewer read a resume and a set of answers describing different careers.
 *
 * Both routes call this. Two copies of the same three-way expression, one per
 * route, is how they drift apart again.
 *
 * With no application number, CVs that may belong to different roles resolve to
 * nothing instead of to the newest one, and so does a hidden employer
 * ("Confidential"). `onAmbiguous` runs in the first case, so the route can tell
 * the user why (#10034).
 */
export async function resolveSessionCv(opts: { company?: string; application?: string; title?: string; onAmbiguous?: () => void }): Promise<string | null> {
  let ambiguous = false;
  const oneRole = async (names: string[], company: CompanyReports) => {
    ambiguous = cvsSpanRoles(reportsByFile(await resolvePdfIndexPath()), names, company);
    if (ambiguous) opts.onAmbiguous?.();
    return !ambiguous;
  };
  if (!opts.application && isHiddenEmployer(opts.company)) return null;
  const direct = await resolveTailoredCv(opts.company, opts.application, oneRole);
  if (direct || ambiguous) return direct;
  // An application number that resolved nothing means THIS role has no tailored
  // CV. Guessing a company off the page title would attach a sibling role's.
  if (opts.application) return null;
  const titled = companyFromTitle(opts.title);
  return isHiddenEmployer(titled) ? null : resolveTailoredCv(titled, undefined, oneRole);
}

/**
 * Best-effort company name from an application form/page title. ATS titles look
 * like "Role - Region @ Company" (Ashby) or "Company — Role" / "Role at Company".
 * Used as a fallback when the apply flow was started by pasting a URL (no offer
 * context) rather than from a report's Apply button.
 */
export function companyFromTitle(title?: string): string {
  const t = (title ?? "").trim();
  if (!t) return "";
  const at = t.match(/@\s*([^|@]+?)\s*$/);
  if (at) return at[1].trim();
  const atWord = t.match(/\bat\s+([A-Z][\w&.\- ]+?)\s*$/);
  if (atWord) return atWord[1].trim();
  return "";
}

/**
 * The name the uploaded CV carries (#6399), from the profile's full name and
 * the tracker row's role, else the form title. See upload-name.mjs.
 */
export function uploadNameForCv(opts: { application?: string; title?: string }): string {
  let fullName = "";
  try {
    const profile = loadYaml(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8")) as { candidate?: { full_name?: string } } | null;
    fullName = profile?.candidate?.full_name ?? "";
  } catch {
    // No or unreadable profile: upload without a name rather than fail the fill.
  }
  const role = (opts.application ? findApplication(opts.application)?.role : undefined) || opts.title || "";
  return cvUploadName({ fullName, role });
}
