import assert from "node:assert/strict";
import test from "node:test";

import { buildSystemPreamble } from "../../src/lib/assistant-preamble.mjs";
import { canOpenFollowups, isAllowedPath } from "../../src/lib/nav-destinations.mjs";

function promptPaths(followupsEnabled) {
  const prompt = buildSystemPreamble(undefined, followupsEnabled);
  return prompt.match(/Valid paths: ([^.]+)\./)[1].split(", ");
}

for (const path of [
  "/", "/explore", "/scheduled-scans", "/pipeline", "/inbox", "/followups", "/portals",
  "/analytics", "/cv", "/workspace", "/documents", "/output", "/diagnostics", "/config",
]) {
  test(`the assistant offers and allows ${path}`, () => {
    assert.equal(isAllowedPath(path, true), true);
    assert.ok(promptPaths(true).includes(path));
  });
}

test("turning off follow-ups hides the destination from the prompt and dispatcher", () => {
  assert.ok(!promptPaths(false).includes("/followups"));
  assert.equal(isAllowedPath("/followups?tab=due", false), false);
  assert.equal(isAllowedPath("/scheduled-scans", false), true);
});

test("navigation accepts queries and fragments on pages and detail views", () => {
  for (const path of [
    "/pipeline/42/cv-studio", "/pipeline/42/apply", "/pipeline/42", "/pipeline/compare",
    "/pipeline?tab=OFFER&min=4", "/apply", "/jobs", "/jobs/run-7", "/documents?tab=cv#latest",
  ]) {
    assert.equal(isAllowedPath(path, false), true, path);
  }
  assert.ok(promptPaths(true).includes("/pipeline/{n}/cv-studio"));
});

test("navigation rejects off-site URLs and unsupported routes", () => {
  for (const path of [
    "https://example.org", "//example.org", "/unknown", "/explore/x/apply",
    "/explore/x/cv-studio", "/pipeline/42/unknown", "/documents/42", "/followups/extra",
  ]) {
    assert.equal(isAllowedPath(path, true), false, path);
  }
});

test("only follow-ups navigation reads the setting, once per attempt", async () => {
  const reads = [];
  let enabled = false;
  const read = async (url, init) => {
    reads.push([url, init.cache]);
    return Response.json({ enabled });
  };
  for (const path of [null, "/documents", "/followups/extra", "/jobs/1?next=/followups"]) {
    await canOpenFollowups(path, read);
  }
  assert.equal(reads.length, 0);
  for (const path of ["/followups?tab=due", "/followups#today"]) {
    assert.equal(isAllowedPath(path, await canOpenFollowups(path, read)), enabled);
    enabled = !enabled;
  }
  assert.deepEqual(reads, Array(2).fill(["/api/followups/cadence?only=enabled", "no-store"]));
});

test("an unavailable or invalid setting cannot authorize follow-ups navigation", async () => {
  for (const read of [
    async () => { throw new Error("offline"); },
    async () => Response.json({ enabled: true }, { status: 500 }),
    async () => new Response("bad json"),
    async () => Response.json({ enabled: "false" }),
  ]) {
    assert.equal(await canOpenFollowups("/followups", read), false);
  }
});
