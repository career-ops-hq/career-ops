// Tests for /api/internships (GET, POST, PUT, DELETE).
//
// Driven for real: the route handlers are imported under the @/ loader,
// CAREER_OPS_CODE_ROOT points to this checkout (so real core scripts run
// in Phase 1), and CAREER_OPS_ROOT points to a disposable temp directory.
// Phase 2 swaps CAREER_OPS_CODE_ROOT to a temp stand-in checkout to verify
// 500 error handling and TSV cleanup, restoring it in finally.
//
// Run (from web/, as `npm test` does):  node --test tests/lib/internships-route.test.mjs

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const CODE_ROOT = dirname(WEB);
const dataRoot = mkdtempSync(join(tmpdir(), "co-internships-route-data-"));

let GET;
let POST;
let PUT;
let DELETE;

const BASE_TRACKER = `# Applications

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-10-01 | Acme Corp | Data Science Intern | 4.2/5 | Evaluated | — | — | source:simplify-github |
| 2 | 2026-10-02 | Beta Inc | SWE Intern | 4.0/5 | Applied | — | — | track:SWE |
| 3 | 2026-10-03 | Delta Co | Product Intern | 3.9/5 | Evaluated | — | — | |
`;

function resetDataRoot(trackerContent = BASE_TRACKER) {
  rmSync(join(dataRoot, "data"), { recursive: true, force: true });
  rmSync(join(dataRoot, "batch"), { recursive: true, force: true });
  mkdirSync(join(dataRoot, "data"), { recursive: true });
  if (trackerContent !== null) {
    writeFileSync(join(dataRoot, "data", "applications.md"), trackerContent, "utf8");
  }
}

function makeReq(method, urlPath, body) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(`http://127.0.0.1${urlPath}`, init);
}

before(async () => {
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  ({ GET, POST, PUT, DELETE } = await import("../../src/app/api/internships/route.ts"));
});

beforeEach(() => {
  resetDataRoot();
});

after(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

// --- Phase 1: Validation + happy paths with real core scripts ---

test("GET returns all internships mapped from applications.md", async () => {
  const res = await GET(makeReq("GET", "/api/internships"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.length, 3);

  const acme = data.find((i) => i.id === "1");
  assert.equal(acme.company, "Acme Corp");
  assert.equal(acme.role, "Data Science Intern");
  assert.equal(acme.status, "wishlist");
  assert.equal(acme.source, "simplify-github");

  const beta = data.find((i) => i.id === "2");
  assert.equal(beta.status, "applied");
  assert.equal(beta.track, "SWE");
});

test("GET ?source= filters internships by source tag", async () => {
  const res = await GET(makeReq("GET", "/api/internships?source=simplify-github"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.length, 1);
  assert.equal(data[0].company, "Acme Corp");
});

test("GET returns [] when applications.md is missing", async () => {
  resetDataRoot(null);
  const res = await GET(makeReq("GET", "/api/internships"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), []);
});

test("GET attaches mapped statusLog entries from status-log.tsv by row number", async () => {
  writeFileSync(
    join(dataRoot, "data", "status-log.tsv"),
    [
      "num\tdate\tfrom\tto\tsource\tnote",
      "1\t2026-10-02\tEvaluated\tApplied\tweb\t",
      "1\t2026-10-06\tApplied\tInterview\tweb\tphone screen",
      "1\t2026-10-12\tInterview\tRejected\tweb\t",
    ].join("\n") + "\n",
    "utf8",
  );

  const res = await GET(makeReq("GET", "/api/internships"));
  assert.equal(res.status, 200);
  const data = await res.json();

  const row1 = data.find((i) => i.id === "1");
  assert.deepEqual(row1.statusLog, [
    { date: "2026-10-02", from: "wishlist", to: "applied" },
    { date: "2026-10-06", from: "applied", to: "interviewing", note: "phone screen" },
    { date: "2026-10-12", from: "interviewing", to: "rejected" },
  ]);

  const row2 = data.find((i) => i.id === "2");
  assert.equal(row2.statusLog, undefined);
});

test("POST rejects invalid JSON bodies with 400", async () => {
  for (const raw of ["not json", "[]", "42"]) {
    const res = await POST(makeReq("POST", "/api/internships", raw));
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "bad json" });
  }
});

test("POST rejects missing company or role with 400", async () => {
  for (const payload of [{ company: "OnlyCo" }, { role: "OnlyRole" }, {}]) {
    const res = await POST(makeReq("POST", "/api/internships", payload));
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "company and role required" });
  }
});

test("POST deduplicates existing company + role case-insensitively with 200", async () => {
  const res = await POST(makeReq("POST", "/api/internships", {
    company: "acme corp",
    role: "data science intern",
  }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.id, "1");
  assert.equal(data.company, "Acme Corp");
});

test("POST adds a new internship via reserve-report-num and merge-tracker", async () => {
  const res = await POST(makeReq("POST", "/api/internships", {
    company: "Gamma Labs",
    role: "ML Intern",
    status: "wishlist",
    track: "DS",
    source: "manual",
  }));
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.company, "Gamma Labs");
  assert.equal(created.role, "ML Intern");
  assert.equal(created.status, "wishlist");

  const listRes = await GET(makeReq("GET", "/api/internships"));
  const list = await listRes.json();
  assert.equal(list.length, 4);
  assert.ok(list.some((i) => i.company === "Gamma Labs" && i.role === "ML Intern"));
});

test("PUT rejects invalid JSON bodies with 400", async () => {
  for (const raw of ["not json", "[]"]) {
    const res = await PUT(makeReq("PUT", "/api/internships", raw));
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "bad json" });
  }
});

test("PUT rejects missing id with 400", async () => {
  const res = await PUT(makeReq("PUT", "/api/internships", { status: "applied" }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "id required" });
});

test("PUT returns 404 for unknown id when updating resumeFile", async () => {
  const res = await PUT(makeReq("PUT", "/api/internships", { id: "999", resumeFile: "cv.pdf" }));
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "not found" });
});

test("PUT updates status via set-status.mjs", async () => {
  const res = await PUT(makeReq("PUT", "/api/internships", { id: "1", status: "interviewing" }));
  assert.equal(res.status, 200);
  const updated = await res.json();
  assert.equal(updated.id, "1");
  assert.equal(updated.status, "interviewing");
});

test("PUT updates resumeFile tag in Notes via set-status.mjs", async () => {
  const res = await PUT(makeReq("PUT", "/api/internships", {
    id: "3",
    resumeFile: "tailored-v2.pdf",
  }));
  assert.equal(res.status, 200);
  const updated = await res.json();
  assert.equal(updated.id, "3");
  assert.equal(updated.resumeFile, "tailored-v2.pdf");
});

test("DELETE rejects missing id with 400", async () => {
  const res = await DELETE(makeReq("DELETE", "/api/internships"));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "id required" });
});

test("DELETE removes row via tracker.mjs delete", async () => {
  const res = await DELETE(makeReq("DELETE", "/api/internships?id=1"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });

  const listRes = await GET(makeReq("GET", "/api/internships"));
  const list = await listRes.json();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, "2");
});

// --- Phase 2: Failure-mode tests with stubbed CAREER_OPS_CODE_ROOT ---

function withStubCodeRoot(scripts, fn) {
  const standIn = mkdtempSync(join(tmpdir(), "co-internships-stub-"));
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(standIn, `${name}.mjs`), body, "utf8");
  }
  const saved = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_CODE_ROOT = standIn;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      process.env.CAREER_OPS_CODE_ROOT = saved;
      rmSync(standIn, { recursive: true, force: true });
    });
}

test("POST cleans up TSV and returns 500 when merge-tracker fails", async () => {
  await withStubCodeRoot(
    {
      "reserve-report-num": 'console.log("099");\n',
      "merge-tracker": "process.exit(1);\n",
    },
    async () => {
      const res = await POST(makeReq("POST", "/api/internships", {
        company: "FailCo",
        role: "Intern",
      }));
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.match(body.error, /^merge failed:/);

      const tsvDir = join(dataRoot, "batch", "tracker-additions");
      const leftover = readdirSync(tsvDir);
      assert.deepEqual(leftover, [], "TSV must be cleaned up on merge failure");
    },
  );
});

test("PUT returns 500 when set-status fails", async () => {
  await withStubCodeRoot(
    {
      "set-status": "process.exit(1);\n",
    },
    async () => {
      const res = await PUT(makeReq("PUT", "/api/internships", {
        id: "1",
        status: "applied",
      }));
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.match(body.error, /^status update failed:/);
    },
  );
});

test("DELETE returns 500 when tracker delete fails", async () => {
  await withStubCodeRoot(
    {
      tracker: "process.exit(1);\n",
    },
    async () => {
      const res = await DELETE(makeReq("DELETE", "/api/internships?id=1"));
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.match(body.error, /^delete failed:/);
    },
  );
});
