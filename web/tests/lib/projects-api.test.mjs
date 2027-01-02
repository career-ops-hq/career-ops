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
  const prevDigest = process.env.CAREER_OPS_ARTICLE_DIGEST;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_ARTICLE_DIGEST;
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
    if (prevDigest === undefined) delete process.env.CAREER_OPS_ARTICLE_DIGEST;
    else process.env.CAREER_OPS_ARTICLE_DIGEST = prevDigest;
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
    const digest = readFileSync(path.join(root, "article-digest.md"), "utf8");
    assert.match(digest, /^## Rate Limiter — Token bucket middleware/m);
    assert.match(digest, /\*\*Skills:\*\* Go, Redis/);
    assert.match(digest, /\*\*Hero metrics:\*\* Handled 20k RPS/);

    const listRes = await getProjects();
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.projects.length, 1);
    assert.equal(listData.projects[0].name, "Rate Limiter");
    assert.deepEqual(listData.projects[0].skills, ["Go", "Redis"]);

    const dupRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Rate Limiter", description: "Duplicate" }),
      }),
    );
    assert.equal(dupRes.status, 409);

    const secondRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Alpha Queue", description: "Work queue" }),
      }),
    );
    assert.equal(secondRes.status, 200);
    const secondJson = await secondRes.json();
    assert.equal(secondJson.project?.name, "Alpha Queue");
  });
});

test("projects POST validates dedup keys, heading separators, skill commas, and relative digest override", async () => {
  await withTempRoot(async (root) => {
    const emptyKeyRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "!!!" }),
      }),
    );
    assert.equal(emptyKeyRes.status, 400);

    const sepRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Foo - Bar" }),
      }),
    );
    assert.equal(sepRes.status, 400);

    const commaSkillRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Compiler", skills: ["C, C++"] }),
      }),
    );
    assert.equal(commaSkillRes.status, 400);

    process.env.CAREER_OPS_ARTICLE_DIGEST = "custom/digest.md";
    mkdirSync(path.join(root, "custom"), { recursive: true });
    const overrideRes = await postProjects(
      new Request("http://fixture.invalid/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Relative Path App", description: "Matches root" }),
      }),
    );
    assert.equal(overrideRes.status, 200);
    const overrideJson = await overrideRes.json();
    assert.equal(overrideJson.project?.name, "Relative Path App");

    const disk = readFileSync(path.join(root, "custom", "digest.md"), "utf8");
    assert.match(disk, /^## Relative Path App — Matches root/m);

    const listRes = await getProjects();
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.projects.length, 1);
    assert.equal(listData.projects[0].name, "Relative Path App");
  });
});

test("projects POST round-trips descriptions with CR, U+2028, and U+2029 separators cleanly", async () => {
  await withTempRoot(async () => {
    for (const [idx, sep] of ["\r", "\u2028", "\u2029"].entries()) {
      const name = `SepApp${idx}`;
      const res = await postProjects(
        new Request("http://fixture.invalid/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, description: `First${sep}Second` }),
        }),
      );
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.project?.name, name);
      assert.equal(data.project?.description, "First Second");
    }

    const listRes = await getProjects();
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.projects.length, 3);
  });
});
