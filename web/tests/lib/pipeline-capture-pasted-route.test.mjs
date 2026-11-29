// POST /api/pipeline/capture with a pasted job description (#7854). Driven for
// real like pipeline-capture-route.test.mjs: the route handler under the @/
// loader, the real capture-jd.mjs in a child process, a temp data root.
//
// Run (from web/):  node --test tests/lib/pipeline-capture-pasted-route.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { captureWriterResult, parseCaptureRequest } from "../../src/lib/core/capture-request.mjs";
import { isJdRef } from "../../src/lib/jd-source.mjs";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const dataRoot = mkdtempSync(join(tmpdir(), "co-capture-pasted-data-"));
let POST;

before(async () => {
  process.env.CAREER_OPS_CODE_ROOT = dirname(WEB);
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  ({ POST } = await import("../../src/app/api/pipeline/capture/route.ts"));
});

// Not restored, for the reason pipeline-capture-route.test.mjs gives: a
// failed test still running must never write into the user's real data.
after(() => rmSync(dataRoot, { recursive: true, force: true }));

function post(body) {
  return POST(new Request("http://127.0.0.1/api/pipeline/capture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

const pipeline = () => (existsSync(join(dataRoot, "data", "pipeline.md")) ? readFileSync(join(dataRoot, "data", "pipeline.md"), "utf8") : "");
const jds = () => (existsSync(join(dataRoot, "jds")) ? readdirSync(join(dataRoot, "jds")) : []);
const jd = (n) => `Backend Engineer ${n}\n\n${"Build the billing service and its job queue. ".repeat(10)}`;

// --- request parsing -----------------------------------------------------------

test("parseCaptureRequest: a paste needs real text, no URL, and a boolean pipeline", () => {
  assert.equal(parseCaptureRequest({ source: "pasted", text: "" }).error, "Paste the job description first.");
  assert.match(parseCaptureRequest({ source: "pasted", text: "Engineer" }).error, /only 8 characters/);
  assert.equal(parseCaptureRequest({ source: "pasted", text: jd(0), url: "https://x.test/1" }).error, "bad request");
  assert.equal(parseCaptureRequest({ source: "pasted", text: jd(0), pipeline: "no" }).error, "bad request");
  assert.equal(parseCaptureRequest({ source: "pasted", text: 12 }).error, "bad request");
  assert.equal(parseCaptureRequest({ source: "pasted", text: jd(0), company: 7 }).error, "bad request");
  assert.equal(parseCaptureRequest({ source: "upload", text: jd(0) }).error, "bad request", "only the one new source exists");
  const ok = parseCaptureRequest({ source: "pasted", text: `\r\n${jd(0)}\r\n`, company: " Acme ", pipeline: false, dataRoot: "/etc", commit: true, push: true });
  assert.deepEqual(ok, { input: { source: "pasted", text: jd(0).trim(), pipeline: false, company: "Acme" } }, "dataRoot, commit and push are never forwarded");
  assert.equal(parseCaptureRequest({ source: "pasted", text: jd(0) }).input.pipeline, true);
});

test("captureWriterResult passes on a reference only in the strict local:jds form", () => {
  const good = "local:jds/2026-11-20_acme_role_0123456789abcdef.md";
  const answer = (reference) => captureWriterResult(JSON.stringify({ ok: true, appended: true, duplicate: false, hasText: true, reference, archived: true }), "", { code: 0, signal: null });
  assert.equal(answer(good).reference, good);
  assert.equal(answer(good).archived, true);
  for (const bad of ["local:jds/../cv.md", "/etc/passwd", "https://x.test/1", 5]) {
    assert.equal("reference" in answer(bad), false, String(bad));
  }
});

// --- the route, end to end -------------------------------------------------------

test("Add to pipeline: one local:jds row, one archive, no worker", async () => {
  const res = await post({ source: "pasted", text: jd(1), company: "Acme", role: "Backend Engineer" });
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.ok, true);
  assert.equal(data.appended, true);
  assert.equal(data.archived, true);
  assert.ok(isJdRef(data.reference), data.reference);
  const name = data.reference.slice("local:jds/".length);
  assert.ok(jds().includes(name));
  assert.match(pipeline(), new RegExp(`^- \\[ \\] ${data.reference.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\| Acme \\| Backend Engineer$`, "m"));
  assert.ok(readFileSync(join(dataRoot, "jds", name), "utf8").includes(jd(1).trim()));
  assert.equal(Object.keys(data).some((k) => /capture|pipeline|dataRoot/.test(k)), false, "no server paths in the answer");
});

test("the same paste again is a duplicate, not a second row", async () => {
  const first = await (await post({ source: "pasted", text: jd(2) })).json();
  const rowsBefore = pipeline();
  const again = await (await post({ source: "pasted", text: jd(2), company: "Renamed" })).json();
  assert.equal(again.duplicate, true);
  assert.equal(again.appended, false);
  assert.equal(again.reference, first.reference);
  assert.equal(pipeline(), rowsBefore);
});

test("Evaluate's capture (pipeline: false) archives without an Inbox row", async () => {
  const before = pipeline();
  const data = await (await post({ source: "pasted", text: jd(3), pipeline: false })).json();
  assert.equal(data.ok, true);
  assert.equal(data.appended, false);
  assert.equal(data.archived, true);
  assert.ok(isJdRef(data.reference));
  assert.equal(pipeline(), before);
  assert.ok(jds().includes(data.reference.slice("local:jds/".length)));
});

test("a refused paste is a 400 with the user-facing reason, and writes nothing", async () => {
  const before = { pipeline: pipeline(), jds: jds().length };
  for (const [body, message] of [
    [{ source: "pasted", text: "   " }, /Paste the job description first/],
    [{ source: "pasted", text: "Senior Engineer at Acme" }, /Paste the whole posting/],
    [{ source: "pasted", text: "x".repeat(200_001) }, /too long to store/],
  ]) {
    const res = await post(body);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, message);
  }
  assert.equal(pipeline(), before.pipeline);
  assert.equal(jds().length, before.jds);
});

test("a symlink where the archive would go fails the capture and is not followed", async (t) => {
  const outside = join(mkdtempSync(join(tmpdir(), "co-capture-pasted-outside-")), "target.md");
  writeFileSync(outside, "untouched");
  t.after(() => rmSync(dirname(outside), { recursive: true, force: true }));
  // Learn the name the capture would use, then plant a link there.
  const probe = await (await post({ source: "pasted", text: jd(4), pipeline: false })).json();
  const linkPath = join(dataRoot, "jds", probe.reference.slice("local:jds/".length));
  rmSync(linkPath);
  try {
    symlinkSync(outside, linkPath);
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return t.skip(`symlinks unavailable: ${error.code}`);
    throw error;
  }
  const before = pipeline();
  const res = await post({ source: "pasted", text: jd(4) });
  assert.equal(res.ok, false);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.equal(readFileSync(outside, "utf8"), "untouched");
  assert.equal(pipeline(), before);
});

test("a URL capture is unchanged by the paste path", async () => {
  const res = await post({ url: "https://jobs.ashbyhq.com/acme/7854" });
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.appended, true);
  assert.equal("reference" in data, false);
  assert.match(pipeline(), /- \[ \] https:\/\/jobs\.ashbyhq\.com\/acme\/7854 .*note: url only/);
});
