// /api/cv/ingest refuses an oversized request while it is still arriving.
//
// The route takes a CV as JSON text (at most MAX_CV_SOURCE_CHARS characters)
// or as one multipart upload (at most MAX_CV_UPLOAD_BYTES). It used to read
// the whole body with req.json() / req.formData() and check the size after,
// so a large request was held in memory in full before the 413. It now counts
// the bytes as they arrive and stops reading past the cap, the way
// /api/jd/extract does. Each fixture body is a stream that records how many
// chunks the route pulled, so the test can tell "refused after reading all of
// it" from "stopped early". The CLI lookup and spawn are stubbed as in
// cv-ingest-oversized-prompt.test.mjs, so no AI CLI is ever started.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const cliStub = `export const resolveCliOrFallback = () => ({ spec: { id: "claude", name: "Fixture CLI", args: (p) => ["-p", p] }, binPath: "/fixture/never-run", substitutedFrom: null });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
const spawnStub = `
import { spawn } from "node:child_process";
export function spawnHeadlessCli(bin, args, options) {
  globalThis.__ingestLaunched = true;
  return spawn(process.execPath, ["-e", "process.exit(0)"], options);
}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({ "@/lib/clis": cliStub, "@/lib/spawn-cli.mjs": spawnStub })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/cv/ingest/route.ts");
const { MAX_CV_UPLOAD_BYTES } = await import("../../src/lib/cv/upload.mjs");

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-cv-ingest-cap-"));
  const previous = { root: process.env.CAREER_OPS_ROOT, code: process.env.CAREER_OPS_CODE_ROOT };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  t.after(() => {
    if (previous.root === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous.root;
    if (previous.code === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = previous.code;
    delete globalThis.__ingestLaunched;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/** A request whose body is `head`, `count` copies of `chunk`, then `tail`; `pulled` counts the copies read. */
function streamedRequest(type, head, chunk, count, tail) {
  const enc = new TextEncoder();
  const state = { pulled: 0, count };
  let sentHead = false;
  const body = new ReadableStream({
    pull(controller) {
      if (!sentHead) { sentHead = true; controller.enqueue(enc.encode(head)); return; }
      if (state.pulled < count) { state.pulled++; controller.enqueue(chunk); return; }
      controller.enqueue(enc.encode(tail));
      controller.close();
    },
  });
  const req = new Request("http://fixture.invalid/api/cv/ingest", { method: "POST", headers: { "Content-Type": type }, body, duplex: "half" });
  return { req, state };
}

test("an oversized JSON CV is refused with 413 before the whole body is read", async t => {
  useRoot(t);
  const chunk = new TextEncoder().encode("a".repeat(64 * 1024));
  const { req, state } = streamedRequest("application/json", '{"cliId":"claude","text":"', chunk, 64, '"}');
  const res = await POST(req);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /too much text/);
  assert.ok(state.pulled < state.count, `the route read ${state.pulled} of ${state.count} chunks`);
  assert.equal(globalThis.__ingestLaunched, undefined, "no CLI was started");
});

test("an upload over the 10 MB rule is refused with 413 before the whole body is read", async t => {
  useRoot(t);
  const boundary = "----fixture-boundary";
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="cliId"\r\n\r\nclaude\r\n`
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cv.txt"\r\nContent-Type: text/plain\r\n\r\n`;
  const chunk = new Uint8Array(1024 * 1024).fill(0x61);
  const count = Math.ceil(MAX_CV_UPLOAD_BYTES / chunk.byteLength) + 4;
  const { req, state } = streamedRequest(`multipart/form-data; boundary=${boundary}`, head, chunk, count, `\r\n--${boundary}--\r\n`);
  const res = await POST(req);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /under 10 MB/);
  assert.ok(state.pulled < state.count, `the route read ${state.pulled} of ${state.count} chunks`);
  assert.equal(globalThis.__ingestLaunched, undefined, "no CLI was started");
});

test("an upload under the cap is still read and passed to the CLI", async t => {
  useRoot(t);
  const form = new FormData();
  form.set("cliId", "claude");
  form.set("file", new File(["# CV -- Fictional Candidate\nBuilt reliable software.\n"], "cv.md", { type: "text/markdown" }));
  const res = await POST(new Request("http://fixture.invalid/api/cv/ingest", { method: "POST", body: form }));
  assert.equal(res.status, 200);
  await res.text();
  assert.equal(globalThis.__ingestLaunched, true);
});
