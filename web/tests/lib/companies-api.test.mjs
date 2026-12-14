import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getCompanies, POST: postCompanies } = await import("../../src/app/api/companies/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-companies-test-"));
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

test("companies GET aggregates tracker + funding and POST manages blacklist atomically", async () => {
  await withTempRoot(async (root) => {
    writeFileSync(
      path.join(root, "data", "applications.md"),
      `| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-01 | Acme AI | Web | ML Engineer | 4.5/5 | Applied | ✅ | [001](../reports/001-acme.md) | ok |
`,
      "utf8",
    );
    writeFileSync(
      path.join(root, "funding.json"),
      JSON.stringify({ "acme ai": { stage: "Series B", total_funding: "$50M" } }),
      "utf8",
    );

    const res = await getCompanies();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.companies.length, 1);
    assert.equal(data.companies[0].stage, "Series B");
    assert.equal(data.companies[0].isBlacklisted, false);

    const bad = await postCompanies(
      new Request("http://fixture.invalid/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Bad\nCorp", action: "blacklist" }),
      }),
    );
    assert.equal(bad.status, 400);

    const bl = await postCompanies(
      new Request("http://fixture.invalid/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Acme AI", action: "blacklist" }),
      }),
    );
    assert.equal(bl.status, 200);
    const writtenBlacklist = readFileSync(path.join(root, "data", "blacklist.md"), "utf8");
    assert.match(writtenBlacklist, /^\| Company \| Since \| Scope \| Reason \|/m);
    assert.match(writtenBlacklist, /^\| Acme AI \| \d{4}-\d{2}-\d{2} \| company \|/m);

    // Reload via GET reflects canonical table row
    const afterAdd = await (await getCompanies()).json();
    assert.equal(afterAdd.companies[0].isBlacklisted, true);

    const ubl = await postCompanies(
      new Request("http://fixture.invalid/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Acme AI", action: "unblacklist" }),
      }),
    );
    assert.equal(ubl.status, 200);
    const afterRemoveText = readFileSync(path.join(root, "data", "blacklist.md"), "utf8");
    assert.doesNotMatch(afterRemoveText, /Acme AI/);
    assert.match(afterRemoveText, /^\| Company \| Since \| Scope \| Reason \|/m);

    const reservedRes = await postCompanies(
      new Request("http://fixture.invalid/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Company", action: "blacklist" }),
      }),
    );
    assert.equal(reservedRes.status, 400);

    writeFileSync(
      path.join(root, "data", "blacklist.md"),
      "| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Company. | 2026-03-01 | company | existing row |\n",
      "utf8",
    );
    const unblacklistReservedRes = await postCompanies(
      new Request("http://fixture.invalid/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Company", action: "unblacklist" }),
      }),
    );
    assert.equal(unblacklistReservedRes.status, 200);
    const cleanedBlacklist = readFileSync(path.join(root, "data", "blacklist.md"), "utf8");
    assert.doesNotMatch(cleanedBlacklist, /\| Company\. \|/);
    assert.match(cleanedBlacklist, /^\| Company \| Since \| Scope \| Reason \|/m);
  });
});

test("companies GET surfaces file-specific error when data/blacklist.md is unreadable", async () => {
  await withTempRoot(async (root) => {
    mkdirSync(path.join(root, "data", "blacklist.md"));
    const res = await getCompanies();
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.match(body.error, /data\/blacklist\.md/);
  });
});

test("companies GET returns 500 on malformed funding.json instead of ignoring errors", async () => {
  await withTempRoot(async (root) => {
    writeFileSync(path.join(root, "funding.json"), "{ invalid json", "utf8");
    const res = await getCompanies();
    assert.equal(res.status, 500);
  });
});
