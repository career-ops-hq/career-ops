import { careerOpsRoot } from "@/lib/career-ops";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { readCandidateInfoFromFile } from "@/lib/candidate-info.mjs";

/**
 * Safely parse config/profile.yml to read candidate name and email.
 * Uses js-yaml and getProfilePath (honoring CAREER_OPS_PROFILE).
 */
export function readCandidateInfo(rootPath?: string): { name: string; email: string } {
  const root = rootPath || careerOpsRoot();
  const profileFile = getProfilePath(root);
  return readCandidateInfoFromFile(profileFile);
}
