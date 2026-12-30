// An unreadable modes/_profile.md must not be replaced by a stub.
//
// rememberFact() appends a fact to the CANONICAL modes/_profile.md. It read the
// file like this:
//
//   let md = "";
//   try { md = fs.readFileSync(p, "utf8"); } catch { md = ""; }
//
// and then decided what to write from whether md looked empty:
//
//   const base = md.trim() ? md.replace(/\n*$/, "\n") : "# Profile customization\n";
//   atomicWrite(p, base + section);
//
// So a profile that EXISTS but cannot be read (EACCES, EISDIR, EIO) took the
// "empty" branch and was overwritten with a one-line stub plus the new note.
// That file is User Layer — the user's archetypes, North Star, negotiation
// scripts and proof points, hand-written, feeding every A-F evaluation — and
// AGENTS.md says the User Layer is NEVER auto-updated. Clobbering it is worse
// than any wrong answer this route could give.
//
// ENOENT still means "no profile yet" and must: the first remembered fact on a
// fresh checkout creates the file. That case has its own test below, because
// the fix is "distinguish the errors", not "refuse when the file is missing".
//
// The unreadable file is a DIRECTORY in its place: readFileSync answers EISDIR,
// which reproduces as a non-root user on every platform the suite runs on,
// unlike chmod 000. web/tests/lib/whats-new-read-failure.test.mjs does the same.
//
// The tests after those cover the opposite mistake: answering "already saved"
// for a fact that is not. The last ones cover text that quotes a marker, and
// spaces around one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
// A file:// URL, not a bare path: `--import` takes a module SPECIFIER, and on
// Windows an absolute path starts with a drive letter that Node reads as a URL
// scheme. POSIX tolerates the path form, so the bug would be invisible locally.
const LOADER = pathToFileURL(join(WEB, "tests", "helpers", "web-ts-alias-loader.mjs")).href;

const REAL_PROFILE = [
  "# Profile customization",
  "",
  "## Archetypes",
  "- Head of Applied AI",
  "- Staff ML Engineer (platform)",
  "",
  "## North Star",
  "Own model deployment end to end, not just the notebook.",
  "",
].join("\n");

const DRIVER = `
const { rememberFact } = await import("@/lib/career-ops.ts");
console.log(JSON.stringify({ result: rememberFact(process.argv[2]) }));
`;

const roots = [];
function makeRoot(prepare) {
  const dir = mkdtempSync(join(tmpdir(), "co-profile-"));
  roots.push(dir);
  mkdirSync(join(dir, "modes"), { recursive: true });
  prepare?.(dir);
  return dir;
}

/** rememberFact()'s answer, from a child with the alias loader registered. */
function callRememberFact(root, fact = "a fact worth keeping") {
  const driver = join(root, "driver.mjs");
  writeFileSync(driver, DRIVER);
  const out = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--import", LOADER, driver, fact],
    {
      cwd: WEB,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: "" },
    },
  );
  // The loader prints deprecation notices to stderr; the payload is the last
  // stdout line, so a future warning cannot break the parse.
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1));
}

test("a readable profile is appended to, and its content survives", () => {
  // The premise. Without this the rest proves nothing: if the happy path did
  // not preserve content, an unreadable file changing nothing would be unremarkable.
  const root = makeRoot((dir) => writeFileSync(join(dir, "modes", "_profile.md"), REAL_PROFILE));
  const res = callRememberFact(root);
  assert.equal(res.result, "ok");

  const after = readFileSync(join(root, "modes", "_profile.md"), "utf8");
  assert.match(after, /Head of Applied AI/, "the user's archetypes must still be there");
  assert.match(after, /Own model deployment end to end/, "and their North Star");
  assert.match(after, /a fact worth keeping/, "with the new fact appended");
});

test("an unreadable profile is refused, not replaced by a stub", () => {
  // THE BUG. A directory where the file belongs: readFileSync answers EISDIR,
  // which is the file being unreadable rather than absent.
  const root = makeRoot((dir) => mkdirSync(join(dir, "modes", "_profile.md")));
  const res = callRememberFact(root);

  assert.equal(res.result, "error", "an unreadable profile must not report success");
  // THE POINT: nothing was written over it. Before the fix this path wrote
  // "# Profile customization\n" plus the note, destroying the real file.
  assert.ok(statSync(join(root, "modes", "_profile.md")).isDirectory(),
    "the path must be exactly as it was found — not replaced by a stub file");
});

test("no profile at all is still a first run, not an error", () => {
  // The other half, and the reason this is not "refuse when the read fails".
  // A fresh checkout has no modes/_profile.md; the first fact creates it.
  const root = makeRoot();
  const res = callRememberFact(root);
  assert.equal(res.result, "ok", "ENOENT means no profile yet, which is normal");

  const after = readFileSync(join(root, "modes", "_profile.md"), "utf8");
  assert.match(after, /a fact worth keeping/);
});

const NOTES = (...facts) => [
  "",
  "## Notes from the web assistant",
  "<!-- co-web-notes:start -->",
  ...facts.map((fact) => `- ${fact}`),
  "<!-- co-web-notes:end -->",
  "",
].join("\n");

/** Save `fact` over a profile holding `profile`; the answer and the file after. */
function rememberOver(profile, fact) {
  const root = makeRoot((dir) => writeFileSync(join(dir, "modes", "_profile.md"), profile));
  const { result } = callRememberFact(root, fact);
  return { result, after: readFileSync(join(root, "modes", "_profile.md"), "utf8") };
}

test("a fact that is only part of a saved note is still saved", () => {
  // The saved note says the opposite, so "already saved" would drop a correction.
  const { result, after } = rememberOver(REAL_PROFILE + NOTES("I do not prefer remote work"), "prefer remote work");
  assert.equal(result, "ok");
  assert.equal(after, REAL_PROFILE + NOTES("I do not prefer remote work", "prefer remote work"));
});

test("text the user wrote by hand does not count as a saved note", () => {
  for (const line of ["I do not prefer remote work", "prefer remote work"]) {
    const { result, after } = rememberOver(`${REAL_PROFILE}- ${line}\n`, "prefer remote work");
    assert.equal(result, "ok", line);
    assert.ok(after.startsWith(`${REAL_PROFILE}- ${line}\n`), "the user's own lines are unchanged");
    assert.ok(after.endsWith(NOTES("prefer remote work")), "and the fact is in the notes");
  }
});

test("the same note is not saved twice", () => {
  // Cut at 300 characters, this fact ends in a space that an editor may strip.
  const long = `${"x".repeat(299)} and more`;
  const saved = REAL_PROFILE + NOTES("prefer remote work", "x".repeat(299));
  for (const profile of [saved, saved.replaceAll("\n", "\r\n")]) {
    for (const fact of ["prefer remote work", "  prefer   remote work ", long]) {
      const { result, after } = rememberOver(profile, fact);
      assert.equal(result, "deduped", fact);
      assert.equal(after, profile, "and the file is left alone");
    }
  }
});

test("a stray end marker above the notes does not make every save add the note again", () => {
  const first = rememberOver(`${REAL_PROFILE}<!-- co-web-notes:end -->\n`, "prefer remote work");
  assert.equal(first.result, "ok");
  const second = rememberOver(first.after, "prefer remote work");
  assert.equal(second.result, "deduped");
  assert.equal(second.after, first.after);
});

test("a note that quotes a marker stays whole when the next one is saved", () => {
  for (const marker of ["<!-- co-web-notes:start -->", "<!-- co-web-notes:end -->"]) {
    for (const quoting of [`use ${marker} here`, marker]) {
      // Over a profile with no notes yet, so the first save makes the block.
      let profile = REAL_PROFILE;
      for (const fact of [quoting, "likes jam"]) {
        const { result, after } = rememberOver(profile, fact);
        assert.equal(result, "ok", fact);
        profile = after;
      }
      assert.ok(profile.endsWith(NOTES(quoting, "likes jam")), profile);
      const again = rememberOver(profile, quoting);
      assert.equal(again.result, "deduped", quoting);
      assert.equal(again.after, profile);
    }
  }
});

test("the user's own text that mentions the markers is not taken for the notes", () => {
  const own = `${REAL_PROFILE}Notes go between <!-- co-web-notes:start --> and <!-- co-web-notes:end --> below.\n`;
  const { result, after } = rememberOver(own, "prefer remote work");
  assert.equal(result, "ok");
  assert.ok(after.startsWith(own), "the user's own lines are unchanged");
  assert.ok(after.endsWith(NOTES("prefer remote work")), "and the fact is in the notes");
});

test("the user's own section after a broken notes block does not count as saved notes", () => {
  // The end marker shares its line, so the first save starts a new block below.
  const broken = NOTES("likes jam").replace("\n<!-- co-web-notes:end -->", " <!-- co-web-notes:end -->");
  const own = `${REAL_PROFILE}${broken}\n## Mine\n- prefer remote work\n`;
  const first = rememberOver(own, "likes tea");
  const second = rememberOver(first.after, "prefer remote work");
  assert.equal(second.result, "ok");
  assert.ok(second.after.startsWith(own), "the user's own lines are unchanged");
  assert.ok(second.after.endsWith(NOTES("likes tea", "prefer remote work")), second.after);
});

test("a marker with spaces around it still counts", () => {
  const spaced = (profile) => profile.replaceAll("<!-- co-web-notes", "  <!-- co-web-notes").replaceAll(" -->", " -->  ");
  for (const lineEnd of ["\n", "\r\n"]) {
    const profile = spaced(REAL_PROFILE + NOTES("likes jam")).replaceAll("\n", lineEnd);
    const { result, after } = rememberOver(profile, "prefer remote work");
    assert.equal(result, "ok");
    assert.equal(after.replaceAll("\r\n", "\n"), spaced(REAL_PROFILE + NOTES("likes jam", "prefer remote work")));
  }
});

process.on("exit", () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
