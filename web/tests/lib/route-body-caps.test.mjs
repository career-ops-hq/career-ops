import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import "../helpers/web-ts-alias-loader.mjs";

// Routes that read their JSON body must stop reading once it is over their
// cap, not buffer a body of any size first and judge it afterwards. Each case
// feeds a body that would run to 64 MB and counts how much of it the route
// pulled before it answered.
const CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CHUNK = new Uint8Array(1024 * 1024).fill(0x20);
const CHUNKS = 64;

function bigRequest(url, method) {
  const state = { pulled: 0 };
  const body = new ReadableStream({
    pull(controller) {
      if (state.pulled >= CHUNKS) return controller.close();
      state.pulled += 1;
      controller.enqueue(CHUNK);
    },
  });
  const req = new Request(url, { method, body, duplex: "half", headers: { "content-type": "application/json" } });
  return { req, state };
}

async function withRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-body-cap-"));
  mkdirSync(path.join(root, "config"));
  const names = ["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE"];
  const previous = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  delete process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  try {
    await fn(root);
  } finally {
    for (const n of names) {
      if (previous[n] === undefined) delete process.env[n];
      else process.env[n] = previous[n];
    }
    rmSync(root, { recursive: true, force: true });
  }
}

const MAX_PULLED = 8; // a cap is a few hundred KB to a few MB; 64 means the body was read whole

test("PUT /api/assistant/chats stops reading an oversized conversation", async () => {
  await withRoot(async () => {
    const { PUT } = await import("../../src/app/api/assistant/chats/route.ts");
    const { req, state } = bigRequest("http://localhost/api/assistant/chats", "PUT");
    const res = await PUT(req);
    assert.equal(res.status, 413);
    assert.ok(state.pulled <= MAX_PULLED, `route pulled ${state.pulled} MB`);
  });
});

test("POST /api/profile stops reading an oversized body", async () => {
  await withRoot(async () => {
    const { POST } = await import("../../src/app/api/profile/route.ts");
    const { req, state } = bigRequest("http://localhost/api/profile", "POST");
    const res = await POST(req);
    assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
    assert.ok(state.pulled <= MAX_PULLED, `route pulled ${state.pulled} MB`);
  });
});

test("POST /api/explore/add stops reading an oversized body", async () => {
  await withRoot(async () => {
    const { POST } = await import("../../src/app/api/explore/add/route.ts");
    const { req, state } = bigRequest("http://localhost/api/explore/add", "POST");
    const res = await POST(req);
    assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
    assert.ok(state.pulled <= MAX_PULLED, `route pulled ${state.pulled} MB`);
  });
});

test("POST and PATCH /api/scheduled-jobs stop reading an oversized body", async () => {
  await withRoot(async () => {
    const collection = await import("../../src/app/api/scheduled-jobs/route.ts");
    const item = await import("../../src/app/api/scheduled-jobs/[id]/route.ts");
    const post = bigRequest("http://localhost/api/scheduled-jobs", "POST");
    const postRes = await collection.POST(post.req);
    assert.ok(postRes.status >= 400 && postRes.status < 500, `POST status ${postRes.status}`);
    assert.ok(post.state.pulled <= MAX_PULLED, `POST pulled ${post.state.pulled} MB`);
    const patch = bigRequest("http://localhost/api/scheduled-jobs/abc", "PATCH");
    const patchRes = await item.PATCH(patch.req, { params: Promise.resolve({ id: "abc" }) });
    assert.ok(patchRes.status >= 400 && patchRes.status < 500, `PATCH status ${patchRes.status}`);
    assert.ok(patch.state.pulled <= MAX_PULLED, `PATCH pulled ${patch.state.pulled} MB`);
  });
});

test("POST /api/apply/session answers a non-string url with a 400, not a thrown TypeError", async () => {
  await withRoot(async () => {
    const { POST } = await import("../../src/app/api/apply/session/route.ts");
    for (const url of [123, ["https://example.com/job"], { a: 1 }, true, null]) {
      const req = new Request("http://localhost/api/apply/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const res = await POST(req);
      assert.equal(res.status, 400, JSON.stringify(url));
    }
  });
});
