import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { careerOpsRoot } from "@/lib/career-ops";
import { runCoreCli, runSetStatus } from "@/lib/core-cli";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { acquireDirLock } from "@/lib/core/dir-lock.mjs";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { resolveTrackerPath } from "@/lib/core/tracker-files.mjs";
import { parseApplications } from "@/lib/tracker-table.mjs";
import { companySlug } from "@/lib/company-slug.mjs";
import { isRealISODate, localISODate } from "@/lib/followups";
import { atomicWriteWithBackup } from "@/lib/core/safe-write";
import * as yaml from "js-yaml";
import { loadYaml } from "@/lib/core/yaml-document.mjs";

const codeRoot = resolveCodeRoot(process.cwd(), process.env);

export function missingKitSource(root: string, exists: (filePath: string) => boolean = fs.existsSync) {
  const cvPath = path.join(root, "cv.md");
  const profilePath = getProfilePath(root);
  if (!exists(cvPath)) return "Create cv.md first.";
  if (!exists(profilePath)) return "Create the configured profile first.";
  return null;
}

export async function withKitLock<T>(filePath: string, operation: () => Promise<T> | T): Promise<T> {
  const lock = await acquireDirLock(`${filePath}.lock`, {
    timeoutMs: 30_000,
    retryMs: 100,
    staleMs: 60_000,
    createParent: true,
  });
  try {
    return await operation();
  } finally {
    lock.release();
  }
}

export function writeAtomicBatch(
  operations: { path: string; content: string }[],
  write = atomicWriteWithBackup,
) {
  const completed: { path: string; backup: string | null; existed: boolean; original: Buffer | null }[] = [];
  try {
    for (const operation of operations) {
      const existed = fs.existsSync(operation.path);
      const original = existed ? fs.readFileSync(operation.path) : null;
      const record = { path: operation.path, backup: null as string | null, existed, original };
      completed.push(record);
      record.backup = write(operation.path, operation.content);
    }
  } catch (error) {
    for (const item of completed.reverse()) {
      try {
        const dir = path.dirname(item.path);
        const tmp = path.join(dir, `.${path.basename(item.path)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
        if (item.backup) {
          fs.copyFileSync(item.backup, tmp);
          fs.renameSync(tmp, item.path);
        } else if (item.original) {
          fs.writeFileSync(tmp, item.original);
          fs.renameSync(tmp, item.path);
        } else if (!item.existed) {
          fs.rmSync(item.path, { force: true });
        }
      } catch {
        // Preserve original write error; backup remains available for recovery.
      }
    }
    throw error;
  }
}

export function kitsDir() { return path.join(careerOpsRoot(), "data", "application-kits"); }

export function readKits() {
  const dir = kitsDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => file.endsWith(".json")).map((file) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    } catch (err: any) {
      if (err?.code === "ENOENT") return null;
      throw new Error(`Failed to read or parse saved kit ${file}: ${err?.message || err}`);
    }
  }).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function identityValue(value: unknown) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function trackerCell(value: unknown) {
  return String(value || "").replace(/[|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function reportLabel(value: unknown) {
  return trackerCell(value).slice(0, 240) || "Unknown";
}

export function kitMarker(id: string) {
  return `Application kit: ${id}`;
}

export function hasKitMarker(notes: string, id: string): boolean {
  const target = kitMarker(id);
  const segments = String(notes || "").split(";").map((s) => s.trim());
  return segments.includes(target);
}

type TrackerRow = {
  number: number;
  company: string;
  role: string;
  report: string;
  notes: string;
};

function readTrackerRows(root: string): TrackerRow[] {
  const trackerPath = resolveTrackerPath(root);
  const content = fs.existsSync(trackerPath) ? fs.readFileSync(trackerPath, "utf8") : "";
  return parseApplications(content, root, codeRoot)
    .map((row) => ({
      number: Number.parseInt(row.n, 10),
      company: row.company || "",
      role: row.role || "",
      report: row.report || "",
      notes: row.notes || "",
    }))
    .filter((row) => Number.isFinite(row.number));
}

export function loadProfileData() {
  const profilePath = getProfilePath(careerOpsRoot());
  try {
    if (!fs.existsSync(profilePath)) return {};
    const content = fs.readFileSync(profilePath, "utf8");
    return (loadYaml(content) as Record<string, any>) || {};
  } catch (err: any) {
    if (err?.code === "ENOENT") return {};
    throw new Error(`Failed to load profile (${profilePath}): ${err?.message || err}`);
  }
}

export function defaultOutreach(kit: { company?: string; role?: string }) {
  const company = kit.company || "the company";
  const role = kit.role || "the role";
  const profile = loadProfileData();
  const name = profile?.name || "Candidate";
  const signoff = [name, profile?.contact?.phone, profile?.contact?.email, profile?.contact?.linkedin]
    .filter(Boolean).join("\n");
  return {
    linkedinRecruiterNote: `Hi, I noticed the ${role} opening at ${company}. Would love to connect and discuss fit!`,
    linkedinHiringManagerMessage: `Hi, I saw ${company} is hiring for a ${role}. I would love to connect and share how I can support the team.`,
    referralRequestMessage: `Hi, I came across the ${role} role at ${company}. If you are open to it, I would love to ask a quick question or request a referral.`,
    hiringManagerColdEmailSubject: `Application / Introduction: ${role} — ${name}`,
    hiringManagerColdEmail: `Dear Hiring Team,\n\nI am writing to express my interest in the ${role} role at ${company}.\n\nBest regards,\n${signoff}`,
    postApplicationEmailSubject: `Follow-up: Application for ${role} — ${name}`,
    postApplicationEmail: `Dear Hiring Team,\n\nI recently submitted my application for the ${role} position at ${company}.\n\nKind regards,\n${signoff}`,
  };
}

export function applicationDate(appliedAt: unknown) {
  const value = typeof appliedAt === "string" ? appliedAt.trim() : "";
  if (isRealISODate(value)) return value;
  const parsed = value ? new Date(value) : new Date();
  return Number.isNaN(parsed.getTime()) ? localISODate() : localISODate(parsed);
}

export async function syncKitToTracker(kit: any, kitFile?: string) {
  const root = careerOpsRoot();
  const today = applicationDate(kit.appliedAt);
  const company = trackerCell(kit.company || "Company");
  const role = trackerCell(kit.role || "Role");
  const companyKey = identityValue(company);
  const roleKey = identityValue(role);
  const score = typeof kit.matchScore === "number" && Number.isFinite(kit.matchScore)
    ? `${kit.matchScore}/5`
    : "";
  const slug = companySlug(company)?.slug || "application";
  const marker = kitMarker(String(kit.id));
  const appsPath = resolveTrackerPath(root);

  // Same content as NEW_TRACKER_CONTENT in tracker-parse.mjs, URL column
  // included; tests/lib/application-kit-route.test.mjs fails if they drift.
  const defaultHeader = "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n";
  const rows = readTrackerRows(root);

  const identityMatches = rows.filter(({ notes }) => hasKitMarker(notes, kit.id));
  if (identityMatches.length > 1) throw new Error(`Ambiguous application-kit identity: ${kit.id}`);
  const roleMatches = rows.filter(({ company: rowCompany, role: rowRole }) =>
    identityValue(rowCompany) === companyKey && identityValue(rowRole) === roleKey);
  if (identityMatches.length === 1) {
    const match = identityMatches[0];
    if (identityValue(match.company) !== companyKey || identityValue(match.role) !== roleKey) {
      throw new Error(`Application-kit identity conflicts with tracker row: ${kit.id}`);
    }
  } else if (roleMatches.length > 1) {
    throw new Error(`Ambiguous company and role match for application kit: ${company} / ${role}`);
  }

  const selected = identityMatches[0] || roleMatches[0];

  if (selected) {
    const rowNum = selected.number;
    const reportLink = selected.report;

    const statusRes = await runSetStatus([
      "--row",
      String(rowNum),
      "Applied",
      "--note",
      marker,
      "--on",
      today,
      "--source",
      "web",
      "--detach-jd-archive",
      "--json",
    ]);
    if (statusRes.code !== 0) {
      throw new Error(`Status update failed for row #${rowNum}: ${statusRes.stderr || statusRes.stdout}`);
    }

    kit.trackerNum = rowNum;
    kit.reportLink = reportLink;
    if (kitFile) {
      writeAtomicBatch([{ path: kitFile, content: `${JSON.stringify(kit, null, 2)}\n` }]);
    }
    return { rowNum, reportLink };
  }

  // New row: allocate report number atomically via reserve-report-num.mjs
  const reserved = await runCoreCli("reserve-report-num", []);
  if (reserved.code !== 0) {
    throw new Error(`Could not reserve a report number: ${reserved.stderr || "reserve-report-num failed"}`);
  }
  const numStr = reserved.stdout.trim();
  const numMatch = numStr.match(/^(\d+)$/);
  if (!numMatch) {
    throw new Error(`reserve-report-num returned unusable number: "${numStr}"`);
  }
  const reportNum = numMatch[1];
  const rowNum = Number.parseInt(reportNum, 10);

  const reportsDir = path.join(root, "reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportFileName = `${reportNum}-${slug}-${today}.md`;
  const reportLink = `reports/${reportFileName}`;
  const reportPath = path.join(reportsDir, reportFileName);
  const machineSummary = yaml.dump({ company, role, score: null }, { noRefs: true, lineWidth: 120 }).trim();
  const fence = "`".repeat(3);
  const reportContent = `# Application: ${reportLabel(company)} — ${reportLabel(role)}\n\n**Date:** ${today}  \n**Status:** Applied  \n\n---\n\n## Machine Summary\n\n${fence}yaml\n${machineSummary}\n${fence}\n\n## Fit Summary\n\nThe model-generated fit summary is shown in the workspace for review and is not persisted as a verified conclusion.\n`;

  const additionsDir = path.join(root, "batch", "tracker-additions");
  fs.mkdirSync(additionsDir, { recursive: true });
  const tsvFileName = `${reportNum}-${slug}.tsv`;
  const tsvPath = path.join(additionsDir, tsvFileName);
  const tsvContent = `num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n${reportNum}\t${today}\t${company}\t${role}\tEvaluated\t${score || "—"}\t❌\t[${reportNum}](${reportLink})\tApplied via Workspace; ${marker}\n`;

  let released = false;
  const releaseReservation = async () => {
    if (!released) {
      released = true;
      await runCoreCli("reserve-report-num", ["--release", reportNum]);
    }
  };

  try {
    // A tracker that exists but is blank gets its header here. A missing one is
    // left to merge-tracker, which creates it where every CLI writer does
    // (data/applications.md, or CAREER_OPS_TRACKER), with the URL column. The
    // read path falls back to the legacy root applications.md when no tracker
    // exists, so creating it here put a first tracker, and the status-log.tsv
    // set-status writes beside it, at the data root.
    if (fs.existsSync(appsPath) && !fs.readFileSync(appsPath, "utf8").trim()) {
      fs.writeFileSync(appsPath, defaultHeader, "utf8");
    }

    writeAtomicBatch([
      { path: reportPath, content: reportContent },
      { path: tsvPath, content: tsvContent },
    ]);

    // Merge through canonical merge-tracker
    const mergeRes = await runCoreCli("merge-tracker", []);
    if (mergeRes.code !== 0) {
      throw new Error(`merge-tracker failed: ${mergeRes.stderr || mergeRes.stdout}`);
    }

    const mergedRows = readTrackerRows(root).filter(({ notes }) => hasKitMarker(notes, kit.id));
    if (mergedRows.length !== 1) {
      throw new Error(`merge-tracker did not produce a unique tracker row for application kit: ${kit.id}`);
    }
    const trackerRowNum = mergedRows[0].number;

    kit.trackerNum = trackerRowNum;
    kit.reportLink = reportLink;
    if (kitFile) {
      writeAtomicBatch([{ path: kitFile, content: `${JSON.stringify(kit, null, 2)}\n` }]);
    }

    await releaseReservation();

    // Transition status to Applied through canonical set-status
    const statusRes = await runSetStatus([
      "--row",
      String(trackerRowNum),
      "Applied",
      "--note",
      marker,
      "--on",
      today,
      "--source",
      "web",
      "--detach-jd-archive",
      "--json",
    ]);
    if (statusRes.code !== 0) {
      throw new Error(`set-status failed for row #${trackerRowNum}: ${statusRes.stderr || statusRes.stdout}`);
    }

    return { rowNum: trackerRowNum, reportLink };
  } catch (err) {
    await releaseReservation();
    throw err;
  }
}
