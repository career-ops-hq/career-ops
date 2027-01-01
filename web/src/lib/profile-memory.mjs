/**
 * profile-memory.mjs: how modes/_profile.md is read back into a prompt.
 *
 * Lives in a plain .mjs, taking the root as a parameter, for the same reason
 * pdf-paths.mjs does. web/tests runs bare `node --test`, which cannot resolve
 * career-ops.ts through the `@/` alias, and this is logic that has to be
 * asserted on as a VALUE. career-ops.ts keeps readMemory() as its entry point
 * and calls in here with careerOpsRoot().
 *
 * The marker constants are exported rather than duplicated. rememberFact() in
 * career-ops.ts is the only WRITER of the managed block. It creates the block
 * with them and finds it again with findNotesBlock(), which is here too.
 */
import fs from "node:fs";
import path from "node:path";

export const NOTES_START = "<!-- co-web-notes:start -->";
export const NOTES_END = "<!-- co-web-notes:end -->";

/**
 * The managed block: `start` is where its start marker's line begins, `end`
 * where its end marker's line begins, which is where the next note goes.
 *
 * A marker counts only when it is alone on its line. A saved note is one line
 * that starts with "- ", so a note that quotes a marker is never taken for one.
 * The end belongs to the nearest start above it: when an older block's end
 * marker is gone, the user's own text after that block is not part of this one.
 *
 * @param {string} md
 * @returns {{ start: number, end: number } | null} null when there is no whole block
 */
export function findNotesBlock(md) {
  let start = -1;
  let at = 0;
  for (const line of md.split("\n")) {
    const text = line.trim();
    if (text === NOTES_START) start = at;
    else if (text === NOTES_END && start !== -1) return { start, end: at };
    at += line.length + 1;
  }
  return null;
}

/** The CANONICAL user-customization file the CLI/TUI reads. */
export function profilePath(root) {
  return path.join(root, "modes", "_profile.md");
}

/**
 * Everything modes/_profile.md says about the user, for injection into a prompt.
 *
 * The whole file, NOT the co-web-notes block. That block is a write-time
 * construct: rememberFact() needs it to know where to append and how to dedupe.
 * It used to double as the read filter, so the reader returned only the bullets
 * the assistant had written about the user and discarded everything the user
 * had written themselves. With no block present, which is the state every
 * install starts in (_profile.template.md ships without one, and rememberFact()
 * is the only thing that ever creates it), the read returned the empty string,
 * and buildPrompt() omits the notes section entirely for an empty memory. A run
 * with no guardrails was byte-indistinguishable from a run that never needed
 * any (#4003).
 *
 * BOTH stores are read, and the non-empty ones are joined. An earlier draft
 * returned the profile as soon as it had content, which made the legacy read
 * below unreachable in exactly the case where it matters: an install that has
 * old notes AND a hand-written profile silently lost the old notes. That is the
 * same failure this file was written to fix, one store further along, and it is
 * invisible for the same reason: buildPrompt() omits the notes section rather
 * than emitting an empty one, so guardrails going missing looks identical to
 * guardrails never existing.
 *
 * Joined with a blank line and nothing else. No synthetic heading marks the
 * boundary: the two files hold the same kind of content, durable notes about the
 * user, and the consumer is a prompt, so a line this function invented would
 * read there as something the user wrote.
 *
 * @param {string} root career-ops home, i.e. careerOpsRoot()
 * @returns {string}
 */
export function readProfileMemory(root) {
  const read = (file) => {
    try {
      return fs.readFileSync(file, "utf8").trim();
    } catch (err) {
      /* ENOENT alone is "nobody ever wrote one", and it is a real state: with a
         separate CAREER_OPS_ROOT the data dir has no modes/ until doctor.mjs
         copies the template in. Every other code means the path is broken or the
         file is unreadable, and returning "" for those is this file's own bug one
         layer down — buildPrompt() omits the notes section for an empty memory,
         so guardrails that exist and failed to read look exactly like guardrails
         nobody ever wrote. ENOTDIR is deliberately NOT folded in here: modes/
         ships with the repo, so a file standing where that directory belongs is a
         broken path rather than a fresh install. */
      if (err?.code === "ENOENT") return "";
      throw err;
    }
  };
  const profile = read(profilePath(root));
  const legacy = read(path.join(root, ".career-ops-web", "memory.md"));
  return [profile, legacy].filter(Boolean).join("\n\n");
}
