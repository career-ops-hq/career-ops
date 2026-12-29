// Tests for profile-archetypes.mjs: the archetype names the Analytics view
// groups reports under, read from {data root}/modes/_profile.md.
//
// Run:  node --test tests/lib/profile-archetypes.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProfileArchetypes, readProfileArchetypes } from "../../src/lib/profile-archetypes.mjs";

function dataRoot(t, profile) {
  const root = mkdtempSync(join(tmpdir(), "co-profile-archetypes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "modes"));
  if (profile !== undefined) writeFileSync(join(root, "modes", "_profile.md"), profile);
  return root;
}

// The shipped template is what a new user's _profile.md starts as.
test("reads the shipped template's Target Roles table", (t) => {
  const template = readFileSync(new URL("../../../modes/_profile.template.md", import.meta.url), "utf8");
  assert.deepEqual(readProfileArchetypes(dataRoot(t, template)), [
    "AI Platform / LLMOps Engineer",
    "Agentic Workflows / Automation",
    "Technical AI Product Manager",
    "AI Solutions Architect",
    "AI Forward Deployed Engineer",
    "AI Transformation Lead",
  ]);
});

test("reads only the first table under Your Target Roles", () => {
  const text = "# Profile\r\n\r\n" +
    "## Your Exit Narrative\n\n| Name | x |\n|---|---|\n| Not an archetype | x |\n\n" +
    "## Your Target Roles\n\n" +
    "<!-- Example:\n| **Commented out** | x |\n-->\n" +
    "<!-- one-line comment -->\n" +
    "| Role | Why |\n|:--|--:|\n" +
    "| **Design Verification Engineer** | UVM |\r\n" +
    "| Physical Design | timing |\n" +
    "|  | empty name |\n\n" +
    "| Second table | ignored |\n\n" +
    "## Your Adaptive Framing\n\n| **Also not one** | x |\n";
  assert.deepEqual(parseProfileArchetypes(text), ["Design Verification Engineer", "Physical Design"]);
});

test("an inline comment is not part of a name, and an empty first cell stays empty", () => {
  const text = "## Your Target Roles\n\n| Archetype | Why |\n|---|---|\n" +
    "| **Data Engineer** <!-- primary --> | pipelines |\n" +
    "<!-- between rows -->\n" +
    "|| Internal note |\n" +
    "|  | spaced empty |\n" +
    "| Analytics Engineer | dbt | <!-- a note that\n" +
    "spans lines --> \n" +
    "<!-- one\nmore --> | ML Engineer | models |\n";
  assert.deepEqual(parseProfileArchetypes(text), ["Data Engineer", "Analytics Engineer", "ML Engineer"]);
});

test("a missing profile or table means no archetypes", (t) => {
  assert.deepEqual(readProfileArchetypes(dataRoot(t)), []);
  assert.deepEqual(readProfileArchetypes(dataRoot(t, "# Profile\n\n## Your Target Roles\n\nTBD\n")), []);
});

test("an unreadable profile is an error, not an empty profile", (t) => {
  const root = dataRoot(t);
  mkdirSync(join(root, "modes", "_profile.md"));
  assert.throws(() => readProfileArchetypes(root), { code: "EISDIR" });
});
