/**
 * cv-roles.mjs: do several CVs for one company belong to different roles?
 *
 * When an application has no tracker number, as after pasting a link, the
 * company name is all the resolver has, and it takes the newest CV for that
 * company. With two roles at one employer that can be the CV written for the
 * other role, uploaded to a real form. The apply flow asks this first, and
 * attaches nothing when the answer is yes (#10034).
 */
import fs from "node:fs";
import path from "node:path";
import { isStandardName, standardReportNumber } from "./cv-match.mjs";
import { parsePdfManifestRows } from "./cv-selection.mjs";

/**
 * Shown when the apply flow refused to pick between roles.
 *
 * @type {{ level: "warn", code: string, message: string }}
 */
export const CV_ROLES_ISSUE = {
  level: "warn",
  code: "cv-ambiguous",
  message: "No tailored CV was attached: the CVs that match this company may be for another role, and nothing here says which one this is. Start from the offer's own page, or attach the right CV yourself before submitting.",
};

const basename = (p) => String(p).split(/[/\\]/).pop().toLowerCase();

/** Report number by PDF file name, from data/pdf-index.tsv. Empty when unreadable. */
function reportsByFile(root) {
  const reports = new Map();
  let text;
  try {
    text = fs.readFileSync(path.join(root, "data", "pdf-index.tsv"), "utf8");
  } catch {
    return reports;
  }
  for (const row of parsePdfManifestRows(text)) {
    if (row.pdf && /^\d+$/.test(row.reportId)) reports.set(basename(row.pdf), Number(row.reportId));
  }
  return reports;
}

/**
 * True for the word a tracker row or a page title carries when the employer is
 * hidden. It names no company, so every CV that contains it is a coincidence.
 *
 * @param {string | undefined} company
 */
export function isHiddenEmployer(company) {
  return /^confidential(?![a-z0-9])/i.test((company ?? "").trim());
}

/**
 * True when the named CVs belong to different roles, or may do.
 *
 * A CV's role is its report: the one the manifest records for the file, else
 * the number a standard name starts with. A report that is not one of the
 * company's own is another company's CV with a similar name. Many older names
 * carry no report. Such a CV belongs to one of the company's roles, so it is
 * safe only while the tracker knows of a single one, and while the words after
 * the company name, which is where those names put a role, are the same.
 *
 * @param {string} root - Career-ops root (see careerOpsRoot()).
 * @param {string[]} filenames - Names in output/ that match the company.
 * @param {{ keys?: string[], trackedReports?: Set<number> | null }} [company]
 *   Its slugs, and the reports the tracker links to it (null when it links
 *   none, or could not be read).
 * @returns {boolean}
 */
export function cvsSpanRoles(root, filenames, { keys = [], trackedReports = null } = {}) {
  const reports = reportsByFile(root);
  const known = new Set();
  const roleWords = new Set();
  let unknown = 0;
  for (const filename of filenames) {
    const name = basename(filename);
    const standard = isStandardName(name);
    const report = reports.get(name) ?? (standard ? standardReportNumber(name) : null);
    if (report != null) known.add(report);
    else unknown += 1;
    if (!standard) roleWords.add(wordsAfterCompany(name, keys));
  }
  if (known.size > 1) return true;
  if (trackedReports?.size && [...known].some((report) => !trackedReports.has(report))) return true;
  if (!unknown || filenames.length < 2) return false;
  if (roleWords.size > 1) return true;
  if (trackedReports?.size) return trackedReports.size > 1;
  return known.size > 0;
}

/** What follows the company in an older name, without its date and version. */
function wordsAfterCompany(name, keys) {
  const stem = name.replace(/\.[^.]*$/, "").replace(/([-.]v\d+|-\d{4}-\d{2}-\d{2})+$/, "");
  for (const key of keys) {
    const at = `${stem}-`.lastIndexOf(`-${key}-`);
    if (at >= 0) return stem.slice(at + key.length + 2);
  }
  return stem;
}
