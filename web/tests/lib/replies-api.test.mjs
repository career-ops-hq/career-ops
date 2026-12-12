import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const { GET: getReplies, POST: postReplies } = await import("../../src/app/api/replies/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-replies-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCand = process.env.CAREER_OPS_REPLY_CANDIDATES;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_REPLY_CANDIDATES = path.join(root, "data", "reply-candidates.json");
  try {
    await fn({ root, candidatesPath: process.env.CAREER_OPS_REPLY_CANDIDATES });
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCand === undefined) delete process.env.CAREER_OPS_REPLY_CANDIDATES;
    else process.env.CAREER_OPS_REPLY_CANDIDATES = prevCand;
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
  });
});
