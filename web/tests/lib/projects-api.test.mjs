import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getProjects, POST: postProjects } = await import("../../src/app/api/projects/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-projects-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  mkdirSync(path.join(root, "config"), { recursive: true });
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const prevTracker = process.env.CAREER_OPS_TRACKER;
  const prevProfile = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    await fn(root);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    if (prevTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prevTracker;
    if (prevProfile === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = prevProfile;
    rmSync(root, { recursive: true, force: true });
  }
}

test("projects GET returns [] when missing (no fabricated seeds) and POST validates URL scheme", async () => {
  await withTempRoot(async (root) => {
    const emptyRes = await getProjects();
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(await emptyRes.json(), { projects: [] });

    const badUrl = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Proj", link: "javascript:alert(1)" }),
      }),
    );
    assert.equal(badUrl.status, 400);

    const okRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Rate Limiter",
          description: "Token bucket middleware",
          skills: "Go, Redis",
          metrics: "Handled 20k RPS",
          link: "https://github.com/example/limiter",
        }),
      }),
    );
    assert.equal(okRes.status, 200);
    const stored = JSON.parse(readFileSync(path.join(root, "data", "projects.json"), "utf8"));
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0].skills, ["Go", "Redis"]);
  });
});
