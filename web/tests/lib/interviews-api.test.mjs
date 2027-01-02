import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getInterviews, POST: postInterviews } = await import("../../src/app/api/interviews/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-interviews-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  mkdirSync(path.join(root, "interview-prep"), { recursive: true });
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const prevTracker = process.env.CAREER_OPS_TRACKER;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_TRACKER;
  try {
    await fn(root);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    if (prevTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prevTracker;
    rmSync(root, { recursive: true, force: true });
  }
}

function postJson(payload) {
  return postInterviews(
    new Request("http://fixture.invalid/api/interviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

test("GET /api/interviews filters active rounds, reads prep files, and flags >30d latency", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-04T12:00:00Z"));
  await withTempRoot(async (root) => {
    const tracker = `# Applications Tracker

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 1 | 2025-01-01 | Acme Corp | Web | Staff Engineer | 4.5/5 | Interview | ✅ | [001](../reports/001-acme.md) | Technical round |
| 2 | 2026-11-30 | Beta Labs | Direct | Platform Lead | 4.2/5 | Evaluated | ✅ | [002](../reports/002-beta.md) | Waiting |
| 3 | 2026-11-29 | Gamma AI | Web | ML Engineer | 4.6/5 | Assessment | ✅ | [003](../reports/003-gamma.md) | Take-home |
| 4 | 2025-01-01 | Delta AI | Web | Applied AI | 4.4/5 | Interview | ✅ | [004](../reports/004-delta.md) | Reached round 2 |
`;
    writeFileSync(path.join(root, "data", "applications.md"), tracker, "utf8");
    writeFileSync(
      path.join(root, "data", "status-log.tsv"),
      "4\t2026-11-28\tApplied\tInterview\tweb\tMoved to interview\n",
      "utf8",
    );
    writeFileSync(path.join(root, "interview-prep", "story-bank.md"), "## Story 1\nLed migration\n", "utf8");
    writeFileSync(path.join(root, "interview-prep", "acme-prep.md"), "# Acme Prep\n", "utf8");

    const res = await getInterviews();
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.interviews.length, 3);
    assert.deepEqual(data.interviews.map((i) => i.company), ["Acme Corp", "Gamma AI", "Delta AI"]);
    assert.match(data.storyBank, /Led migration/);
    assert.deepEqual(data.prepFiles, ["acme-prep.md"]);
    assert.equal(data.latencyAlerts.length, 1);
    assert.equal(data.latencyAlerts[0].company, "Acme Corp");
    assert.ok(data.latencyAlerts[0].daysSinceUpdate >= 30);
  });
});

test("POST /api/interviews rejects malformed bodies and missing required fields", async () => {
  await withTempRoot(async () => {
    for (const badBody of ["null", "[]", '"str"', "123", "{bad"]) {
      const res = await postJson(badBody);
      assert.equal(res.status, 400);
    }

    const badAction = await postJson({ action: "unknown" });
    assert.equal(badAction.status, 400);

    const noCompany = await postJson({ action: "debrief", company: "   " });
    assert.equal(noCompany.status, 400);

    const badConfidence = await postJson({ action: "debrief", company: "Acme", confidence: { toString: 0 } });
    assert.equal(badConfidence.status, 400);

    const noAnswer = await postJson({ action: "practice-feedback", answer: "   " });
    assert.equal(noAnswer.status, 400);
  });
});

test("POST /api/interviews debrief writes Round N format under {company-slug}-{role-slug}.md and keeps non-Latin companies distinct", async () => {
  await withTempRoot(async (root) => {
    const res = await postJson({
      action: "debrief",
      company: "../Acme / Café",
      role: "Staff Engineer",
      round: "System Design",
      question: "How would you shard the write log?",
      answer: "Partitioned by tenant with quorum writes.",
      confidence: 99,
      notes: "Review replication lag trade-offs.",
      date: "2026-12-01",
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.file, "acme-cafe-staff-engineer.md");
    assert.equal(data.roundNumber, 1);

    const res2 = await postJson({
      action: "debrief",
      company: "../Acme / Café",
      role: "Staff Engineer",
      round: "Behavioral",
      question: "Tell me about a conflict.",
      answer: "Aligned on SLAs.",
      confidence: 4,
      date: "2026-12-03",
    });
    assert.equal(res2.status, 200);
    const data2 = await res2.json();
    assert.equal(data2.file, data.file);
    assert.equal(data2.roundNumber, 2);

    const savedPath = path.join(root, "interview-prep", data.file);
    assert.equal(existsSync(savedPath), true);
    const text = readFileSync(savedPath, "utf8");
    assert.match(text, /# Interview Prep & Debrief: \.\.\/Acme \/ Café — Staff Engineer/);
    assert.match(text, /## Round 1 Debrief — 2026-12-01/);
    assert.match(text, /## Round 2 Debrief — 2026-12-03/);
    assert.match(text, /\*\*Confidence:\*\* 5\/5/);
    assert.match(text, /Review replication lag trade-offs\./);

    const tokyo = await (await postJson({ action: "debrief", company: "東京", role: "Engineer", date: "2026-12-04" })).json();
    const osaka = await (await postJson({ action: "debrief", company: "大阪", role: "Engineer", date: "2026-12-04" })).json();
    assert.notEqual(tokyo.file, osaka.file);
    assert.notEqual(tokyo.file, "interview-debrief.md");

    const acmeFirst = await (
      await postJson({ action: "debrief", company: "Acme", role: "AI Engineer", date: "2026-12-04", notes: "First pair" })
    ).json();
    assert.equal(acmeFirst.file, "acme-ai-engineer.md");
    const acmeSecond = await (
      await postJson({ action: "debrief", company: "Acme AI", role: "Engineer", date: "2026-12-04", notes: "Second pair" })
    ).json();
    assert.notEqual(acmeSecond.file, acmeFirst.file);
    assert.equal(acmeSecond.roundNumber, 1);
    const acmeSecondRound2 = await (
      await postJson({ action: "debrief", company: "Acme AI", role: "Engineer", date: "2026-12-05", notes: "Round 2" })
    ).json();
    assert.equal(acmeSecondRound2.file, acmeSecond.file);
    assert.equal(acmeSecondRound2.roundNumber, 2);
    assert.match(readFileSync(path.join(root, "interview-prep", acmeFirst.file), "utf8"), /First pair/);
    assert.doesNotMatch(readFileSync(path.join(root, "interview-prep", acmeFirst.file), "utf8"), /Second pair/);
  });
});

test("POST /api/interviews practice-feedback evaluates STAR+R elements deterministically", async () => {
  await withTempRoot(async () => {
    const shortRes = await postJson({
      action: "practice-feedback",
      question: "Tell me about an outage.",
      answer: "We fixed the cache quickly.",
    });
    assert.equal(shortRes.status, 200);
    const shortData = await shortRes.json();
    assert.equal(shortData.feedback.score, "Needs Detail");

    const strongRes = await postJson({
      action: "practice-feedback",
      question: "Tell me about an outage.",
      answer:
        "Situation: At Acme during peak traffic, checkout latency spiked. I designed and implemented a token-bucket rate limiter and circuit breaker across 4 services, cutting p99 latency by 45% for 20000 users. Lesson learned: always test backpressure earlier.",
    });
    assert.equal(strongRes.status, 200);
    const strongData = await strongRes.json();
    assert.equal(strongData.feedback.score, "Strong");
  });
});
