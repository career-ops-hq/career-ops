import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getReplies, POST: postReplies } = await import("../../src/app/api/replies/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-replies-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const prevCand = process.env.CAREER_OPS_REPLY_CANDIDATES;
  const prevTracker = process.env.CAREER_OPS_TRACKER;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  process.env.CAREER_OPS_REPLY_CANDIDATES = path.join(root, "data", "reply-candidates.json");
  delete process.env.CAREER_OPS_TRACKER;
  try {
    await fn({ root, candidatesPath: process.env.CAREER_OPS_REPLY_CANDIDATES });
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    if (prevCand === undefined) delete process.env.CAREER_OPS_REPLY_CANDIDATES;
    else process.env.CAREER_OPS_REPLY_CANDIDATES = prevCand;
    if (prevTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prevTracker;
    rmSync(root, { recursive: true, force: true });
  }
}

function postJson(payload) {
  return postReplies(
    new Request("http://fixture.invalid/api/replies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

test("replies GET returns empty list when file is missing and fixed 500 when corrupt", async () => {
  await withTempRoot(async ({ candidatesPath }) => {
    const res1 = await getReplies();
    assert.equal(res1.status, 200);
    assert.deepEqual(await res1.json(), { candidates: [] });

    writeFileSync(candidatesPath, '{"secret":"leak"', "utf8");
    const res2 = await getReplies();
    assert.equal(res2.status, 500);
    const errBody = await res2.json();
    assert.equal(errBody.error, "Failed to read reply candidates");
    assert.doesNotMatch(errBody.error, /secret/);
  });
});

test("replies POST classifies rejections containing offer words and scheduling messages with unfortunately", async () => {
  await withTempRoot(async () => {
    const schedRes = await postJson({
      message: "Unfortunately Sarah is out on Monday, but we would love to schedule a call to interview you this week.",
      subject: "Next steps with Acme",
    });
    assert.equal(schedRes.status, 200);
    assert.equal((await schedRes.json()).candidate.classification, "interview");

    const rejWithOfferRes = await postJson({
      message: "Thank you for interviewing. Unfortunately, we will not be offering you the role and offered the position to another candidate.",
      subject: "Update from Acme",
    });
    assert.equal(rejWithOfferRes.status, 200);
    assert.equal((await rejWithOfferRes.json()).candidate.classification, "rejection");

    const rejRes = await postJson({
      message: "Thank you for speaking with us. Unfortunately, we have decided to move forward with other candidates.",
      subject: "Your application at Acme",
    });
    assert.equal(rejRes.status, 200);
    assert.equal((await rejRes.json()).candidate.classification, "rejection");
  });
});

test("replies POST rejects invalid JSON and returns fixed 500 without leaking raw parser errors", async () => {
  await withTempRoot(async ({ candidatesPath }) => {
    for (const bad of ["null", "[]", "{"]) {
      const badRes = await postJson(bad);
      assert.equal(badRes.status, 400);
    }

    writeFileSync(candidatesPath, "{ broken json", "utf8");
    const res1 = await postJson({ message: "Hello", subject: "Test" });
    assert.equal(res1.status, 500);
    assert.equal((await res1.json()).error, "Failed to parse data/reply-candidates.json");

    writeFileSync(candidatesPath, JSON.stringify({ foo: "bar" }), "utf8");
    const res2 = await postJson({ message: "Hello", subject: "Test" });
    assert.equal(res2.status, 500);
    assert.equal((await res2.json()).error, "Failed to parse data/reply-candidates.json");

    writeFileSync(candidatesPath, "[null]", "utf8");
    const res3 = await getReplies();
    assert.equal(res3.status, 500);
    assert.equal(readFileSync(candidatesPath, "utf8"), "[null]");
  });
});

test("replies POST persists reply-watch schema via paste-reply CLI, avoids Meta/metadata collision, and omits suggestedStatus for other", async () => {
  await withTempRoot(async ({ root, candidatesPath }) => {
    writeFileSync(
      path.join(root, "data", "applications.md"),
      [
        "# Applications Tracker",
        "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
        "|---|------|---------|------|-------|--------|-----|--------|-------|",
        "| 1 | 2026-01-01 | Meta | Staff Engineer | 4.5/5 | Interview | ✅ | [1](reports/1.md) | |",
        "| 2 | 2026-01-02 | Stripe | Platform Engineer | 4.4/5 | Applied | ✅ | [2](reports/2.md) | |",
        "",
      ].join("\n"),
      "utf8",
    );

    const metaRes = await postJson({
      sender: "hr@stripe.com",
      subject: "Follow up",
      message: "Stripe wants to invite you to an interview on metadata pipelines.",
    });
    assert.equal(metaRes.status, 200);
    const metaPayload = await metaRes.json();
    assert.equal(metaPayload.candidate.matchedCompany, "Stripe");
    assert.equal(metaPayload.candidate.matchedAppNumber, "2");
    assert.equal(metaPayload.candidate.classification, "interview");

    const otherRes = await postJson({
      message: "Quick ping from Meta recruiter.",
      subject: "Checking in",
    });
    assert.equal(otherRes.status, 200);
    const otherPayload = await otherRes.json();
    assert.equal(otherPayload.candidate.classification, "other");
    assert.equal(otherPayload.candidate.suggestedStatus, undefined);
    assert.notEqual(otherPayload.candidate.id, metaPayload.candidate.id);

    const disk = JSON.parse(readFileSync(candidatesPath, "utf8"));
    assert.equal(disk.length, 2);
    assert.deepEqual(Object.keys(disk[0]).sort(), ["body_snippet", "from", "message_id", "signal", "subject"]);
    assert.equal(disk[0].classification, undefined);

    const listRes = await getReplies();
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.candidates.length, 2);
    assert.equal(listData.candidates[0].classification, "other");
    assert.equal(listData.candidates[1].matchedCompany, "Stripe");
    assert.equal(listData.candidates[0].date, undefined);
  });
});

test("replies POST and GET resolve relative CAREER_OPS_REPLY_CANDIDATES against the same root", async () => {
  await withTempRoot(async ({ root }) => {
    process.env.CAREER_OPS_REPLY_CANDIDATES = path.join("data", "custom-replies.json");
    const postRes = await postJson({
      sender: "hr@acme.test",
      subject: "Interview invite",
      message: "Would love to schedule an interview with you.",
    });
    assert.equal(postRes.status, 200);
    const savedFile = path.join(root, "data", "custom-replies.json");
    const disk = JSON.parse(readFileSync(savedFile, "utf8"));
    assert.equal(disk.length, 1);

    const listRes = await getReplies();
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.candidates.length, 1);
    assert.equal(listData.candidates[0].id, disk[0].message_id);
  });
});

test("replies POST attaches matchedAppReport and matchedAppStatus when tracker row matches sender domain", async () => {
  await withTempRoot(async ({ root }) => {
    writeFileSync(
      path.join(root, "data", "applications.md"),
      [
        "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
        "|---|---|---|---|---|---|---|---|---|",
        "| 7 | 2026-12-01 | Northwind | ML Engineer | 4.5/5 | Applied | ✅ | [7](reports/007-northwind.md) | |",
        "",
      ].join("\n"),
      "utf8",
    );
    const postRes = await postJson({
      sender: "talent@northwind.io",
      subject: "Next steps",
      message: "Please schedule an interview call with the hiring manager.",
    });
    assert.equal(postRes.status, 200);
    const payload = await postRes.json();
    assert.equal(payload.candidate.matchedCompany, "Northwind");
    assert.equal(payload.candidate.matchedAppNumber, "7");
    assert.equal(payload.candidate.matchedAppReport, "[7](reports/007-northwind.md)");
    assert.equal(payload.candidate.matchedAppStatus, "Applied");
  });
});
