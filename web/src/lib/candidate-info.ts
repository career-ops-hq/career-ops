import fs from "node:fs";
import * as yaml from "js-yaml";
import { careerOpsRoot } from "@/lib/career-ops";
import { getProfilePath } from "@/lib/core/profile-path.mjs";

/**
 * Safely parse config/profile.yml to read candidate name and email.
 * Uses js-yaml and getProfilePath (honoring CAREER_OPS_PROFILE).
 */
export function readCandidateInfo(rootPath?: string): { name: string; email: string } {
  const root = rootPath || careerOpsRoot();
  const profileFile = getProfilePath(root);
  let name = "Candidate";
  let email = "applicant@example.com";
  try {
    if (fs.existsSync(profileFile)) {
      const parsed = yaml.load(fs.readFileSync(profileFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const candidate =
          record.candidate && typeof record.candidate === "object" && !Array.isArray(record.candidate)
            ? (record.candidate as Record<string, unknown>)
            : record;
        if (typeof candidate.full_name === "string" && candidate.full_name.trim()) {
          name = candidate.full_name.trim();
        } else if (typeof candidate.name === "string" && candidate.name.trim()) {
          name = candidate.name.trim();
        }
        if (typeof candidate.email === "string" && candidate.email.trim()) {
          email = candidate.email.trim();
        }
      }
    }
  } catch {
    /* fallback to defaults */
  }
  return { name, email };
}
