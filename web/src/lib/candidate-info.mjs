import fs from "node:fs";
import { hasYamlContent, loadYaml } from "./core/yaml-document.mjs";

const DEFAULT_CANDIDATE_INFO = Object.freeze({
  name: "Candidate",
  email: "applicant@example.com",
});

/**
 * Safely read candidate name and email from a resolved `config/profile.yml` path.
 * Missing (`ENOENT`), empty, or comment-only files fall back to defaults;
 * unreadable or malformed profile files throw so callers surface the error
 * instead of inventing identity.
 *
 * @param {string} profileFile
 * @returns {{ name: string; email: string }}
 */
export function readCandidateInfoFromFile(profileFile) {
  let raw;
  try {
    raw = fs.readFileSync(profileFile, "utf8");
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return { ...DEFAULT_CANDIDATE_INFO };
    }
    throw err;
  }

  if (!hasYamlContent(raw)) {
    return { ...DEFAULT_CANDIDATE_INFO };
  }

  const parsed = loadYaml(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("config/profile.yml must contain named settings, not a list or single value.");
  }

  const record = /** @type {Record<string, unknown>} */ (parsed);
  const candidate =
    record.candidate && typeof record.candidate === "object" && !Array.isArray(record.candidate)
      ? /** @type {Record<string, unknown>} */ (record.candidate)
      : record;

  let name = DEFAULT_CANDIDATE_INFO.name;
  let email = DEFAULT_CANDIDATE_INFO.email;

  if (typeof candidate.full_name === "string" && candidate.full_name.trim()) {
    name = candidate.full_name.trim();
  } else if (typeof candidate.name === "string" && candidate.name.trim()) {
    name = candidate.name.trim();
  }
  if (typeof candidate.email === "string" && candidate.email.trim()) {
    email = candidate.email.trim();
  }

  return { name, email };
}
