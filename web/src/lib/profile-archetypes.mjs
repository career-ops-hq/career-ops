// The user's archetypes for the Analytics view: the first column of the first
// table under "## Your Target Roles" in {data root}/modes/_profile.md, the table
// modes/_shared.md names as authoritative for archetype detection. Mirrors
// LoadProfileArchetypes in dashboard/internal/data/profile_archetypes.go, so
// the web view and the TUI group the same reports the same way.
import fs from "node:fs";
import { profilePath } from "./profile-memory.mjs";

const TARGET_ROLES_HEADING = /^#{1,6}\s+Your Target Roles\s*$/i;
const MARKDOWN_HEADING = /^#{1,6}\s/;
const SEPARATOR_CELL = /^:?-+:?$/;

/**
 * The text of one line outside HTML comments, and whether a comment is still
 * open at its end. Mirrors stripHTMLComments in profile_archetypes.go.
 */
function stripHtmlComments(line, inComment) {
  let visible = "";
  let rest = line;
  while (rest) {
    if (inComment) {
      const end = rest.indexOf("-->");
      if (end < 0) return [visible, true];
      rest = rest.slice(end + 3);
      inComment = false;
      continue;
    }
    const start = rest.indexOf("<!--");
    if (start < 0) return [visible + rest, false];
    visible += rest.slice(0, start);
    rest = rest.slice(start + 4);
    inComment = true;
  }
  return [visible, inComment];
}

/**
 * Archetype names from _profile.md text. A missing section or table gives [].
 * HTML comments, the header row and the separator row are skipped, and
 * emphasis markers around a name are stripped.
 */
export function parseProfileArchetypes(text) {
  const names = [];
  let inSection = false;
  let inComment = false;
  let inTable = false;
  let headerSeen = false;
  for (const raw of String(text ?? "").split("\n")) {
    const wasInComment = inComment;
    let visible;
    [visible, inComment] = stripHtmlComments(raw, inComment);
    const line = visible.trim();
    // A line that held only a comment is skipped; a blank line still ends the table.
    if (!line && (wasInComment || raw.includes("<!--"))) continue;
    if (MARKDOWN_HEADING.test(line)) {
      if (inSection) break;
      inSection = TARGET_ROLES_HEADING.test(line);
      continue;
    }
    if (!inSection) continue;
    if (!line.startsWith("|")) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    if (!headerSeen) {
      headerSeen = true;
      continue;
    }
    // Only the outer pipe: "|| note |" has an empty first cell.
    const first = line.slice(1).split("|")[0].trim();
    if (SEPARATOR_CELL.test(first)) continue;
    const name = first.replace(/^[*_]+|[*_]+$/g, "").trim();
    if (name) names.push(name);
  }
  return names;
}

/**
 * The archetypes in {dataRoot}/modes/_profile.md. A missing file gives [];
 * any other read failure throws, so an unreadable profile is reported rather
 * than shown as a profile with no archetypes.
 *
 * @param {string} dataRoot career-ops home, i.e. careerOpsRoot()
 */
export function readProfileArchetypes(dataRoot) {
  let text;
  try {
    text = fs.readFileSync(profilePath(dataRoot), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
  return parseProfileArchetypes(text);
}
