import assert from "node:assert/strict";
import test from "node:test";

import "../helpers/web-ts-alias-loader.mjs";
import { buildSystemPreamble } from "../../src/lib/assistant-preamble.mjs";

const { dispatch } = await import("../../src/app/actions/registry.ts");

function navigate(path, followupsEnabled = true) {
  const pushed = [];
  const result = dispatch("navigate", { path }, { followupsEnabled, push: (p) => pushed.push(p) });
  assert.equal(result.status, pushed.length ? "done" : "ignored");
  return pushed;
}

function promptPaths(followupsEnabled) {
  const prompt = buildSystemPreamble(undefined, followupsEnabled);
  return prompt.match(/Valid paths: ([^.]+)\./)[1].split(", ");
}

for (const path of [
  "/", "/explore", "/scheduled-scans", "/pipeline", "/followups", "/portals",
  "/analytics", "/cv", "/workspace", "/documents", "/output", "/config",
]) {
  test(`the assistant offers and opens ${path}`, () => {
    assert.deepEqual(navigate(path), [path]);
    assert.ok(promptPaths(true).includes(path));
  });
}

test("turning off follow-ups hides the destination from the prompt and dispatcher", () => {
  assert.ok(!promptPaths(false).includes("/followups"));
  assert.deepEqual(navigate("/followups?tab=due", false), []);
  assert.deepEqual(navigate("/scheduled-scans", false), ["/scheduled-scans"]);
});

test("navigation preserves queries and fragments on pages and detail views", () => {
  for (const path of [
    "/pipeline/42/cv-studio", "/pipeline/42/apply", "/pipeline/42", "/pipeline/compare",
    "/pipeline?tab=OFFER&min=4", "/apply", "/jobs", "/jobs/run-7", "/documents?tab=cv#latest",
  ]) {
    assert.deepEqual(navigate(path), [path], path);
  }
  assert.ok(promptPaths(true).includes("/pipeline/{n}/cv-studio"));
});

test("navigation rejects off-site URLs and unsupported routes", () => {
  for (const path of [
    "https://example.org", "//example.org", "/unknown", "/explore/x/apply",
    "/explore/x/cv-studio", "/pipeline/42/unknown", "/documents/42", "/followups/extra",
  ]) {
    assert.deepEqual(navigate(path), [], path);
  }
});
