// /api/prep-progress receives the whole progress object on every edit, so it
// takes a saved state up to PROGRESS_STATE_MAX_BYTES (measured as compact
// UTF-8 JSON), or the compact size of the saved state when that is larger,
// plus room for one edit, rather than the 1 MiB default: the route takes any
// state the GET returns, and anything over is refused without a write. (Next's
// proxy in front buffers only about 10 MiB of body, so a larger one never
// reaches the route whole.)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const { GET, PUT } = await import("../../src/app/api/prep-progress/route.ts");
const { PROGRESS_EDIT_BYTES, PROGRESS_STATE_MAX_BYTES, progressBytes } = await import("../../src/lib/prep.mjs");
const PROGRESS_MAX_BYTES = PROGRESS_STATE_MAX_BYTES + PROGRESS_EDIT_BYTES;

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-prep-cap-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

const put = (body) => PUT(new Request("http://fixture.invalid/api/prep-progress", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
}));
const fullLists = (companies, text = "Practice the system design round.".padEnd(300, ".")) => {
  const tasks = {};
  for (let c = 0; c < companies; c++) {
    tasks[`fictional-co-${c}`] = Array.from({ length: 200 }, (_, i) => ({ id: `t${c}-${i}`.padEnd(40, "0"), text, done: false }));
  }
  return { ticks: {}, tasks };
};
// 300 CJK characters: 900 bytes of UTF-8 per task, three times the ASCII case.
const CJK = "界".repeat(300);

test("twenty full task lists save although the body is over 1 MiB", async t => {
  const root = useRoot(t);
  const body = JSON.stringify(fullLists(20));
  assert.ok(Buffer.byteLength(body) > 1024 * 1024);
  const res = await put(body);
  assert.equal(res.status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "prep-progress.json"), "utf8"));
  assert.equal(Object.keys(saved.tasks).length, 20);
});

test("a large CJK state round-trips: saved, read back by GET, saved again", async t => {
  useRoot(t);
  const state = fullLists(40, CJK);
  const bytes = progressBytes(state);
  assert.ok(bytes > 7 * 1024 * 1024 && bytes <= PROGRESS_STATE_MAX_BYTES, String(bytes));
  assert.equal((await put(state)).status, 200);
  const back = await (await GET()).json();
  assert.equal(progressBytes(back), bytes);
  back.tasks["fictional-co-0"].push({ id: "new", text: CJK, done: false });
  back.tasks["fictional-co-0"].shift(); // one edit: swap a task, stay at the limit's side
  assert.equal((await put(back)).status, 200);
});

test("a state over the limit is refused with 413 and nothing is written", async t => {
  const root = useRoot(t);
  const state = fullLists(48, CJK);
  const body = JSON.stringify(state);
  assert.ok(progressBytes(state) > PROGRESS_STATE_MAX_BYTES && Buffer.byteLength(body) < PROGRESS_MAX_BYTES);
  const res = await put(body);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /over 8 MiB/);
  assert.equal(fs.existsSync(path.join(root, "data", "prep-progress.json")), false);
});

test("a body that is not a JSON object is still a 400", async t => {
  useRoot(t);
  assert.equal((await put("[]")).status, 400);
  assert.equal((await put("{not json")).status, 400);
});

const seed = (root, state) => {
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "prep-progress.json"), JSON.stringify(state, null, 2));
};

test("progress saved before the limit, over 8 MiB, still loads and saves", async t => {
  const root = useRoot(t);
  const legacy = fullLists(50, CJK);
  assert.ok(progressBytes(legacy) > PROGRESS_STATE_MAX_BYTES);
  seed(root, legacy);
  const back = await (await GET()).json();
  assert.equal(progressBytes(back), progressBytes(legacy));
  back.tasks["fictional-co-0"][0].done = true;
  assert.equal((await put(back)).status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "prep-progress.json"), "utf8"));
  assert.equal(saved.tasks["fictional-co-0"][0].done, true);
  assert.equal(Object.keys(saved.tasks).length, 50);
});

test("saving at the limit never grows the allowance for the next save", async t => {
  useRoot(t);
  let n = 1;
  while (progressBytes(fullLists(n + 1, CJK)) <= PROGRESS_STATE_MAX_BYTES) n++;
  assert.equal((await put(fullLists(n, CJK))).status, 200);
  assert.equal((await put(fullLists(n + 1, CJK))).status, 413);
});

test("ticking and unticking at the grandfathered limit always saves", async t => {
  const root = useRoot(t);
  seed(root, fullLists(50, CJK));
  const state = await (await GET()).json();
  // Each save answers with the new revision, which the next one starts from, as in the viewer.
  for (const done of [true, false, true]) {
    state.tasks["fictional-co-0"][0].done = done;
    const res = await put(state);
    assert.equal(res.status, 200);
    state.revision = (await res.json()).revision;
  }
});

test("long company and tick keys in saved progress survive GET and the next save", async t => {
  const root = useRoot(t);
  const longCompany = "c".repeat(2000);
  const longTick = `interview-prep/${"f".repeat(1500)}.md::Practice`;
  seed(root, { ticks: { [longTick]: true }, tasks: { [longCompany]: [{ id: "a", text: "Prep", done: false }] } });
  const back = await (await GET()).json();
  assert.equal(back.ticks[longTick], true);
  assert.ok(back.tasks[longCompany]);
  assert.equal((await put(back)).status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "prep-progress.json"), "utf8"));
  assert.equal(saved.ticks[longTick], true);
  assert.ok(saved.tasks[longCompany]);
});

test("thirty full task lists save too", async t => {
  useRoot(t);
  const body = JSON.stringify(fullLists(30));
  assert.ok(Buffer.byteLength(body) > 2 * 1024 * 1024);
  assert.equal((await put(body)).status, 200);
});

test("a body over the cap is refused with 413 and a size message, without writing", async t => {
  const root = useRoot(t);
  const body = `{"ticks":{},"tasks":{},"pad":"${"x".repeat(PROGRESS_MAX_BYTES)}"}`;
  const res = await put(body);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /over 8 MiB/);
  assert.equal(fs.existsSync(path.join(root, "data", "prep-progress.json")), false);
});

test("a damaged saved file is refused like GET does, and left alone", async t => {
  const root = useRoot(t);
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  const file = path.join(root, "data", "prep-progress.json");
  fs.writeFileSync(file, "{ damaged");
  const res = await put(fullLists(30));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /could not be read/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ damaged");
});

test("a body that breaks off while it is read is a 400, not a thrown error", async t => {
  useRoot(t);
  const body = new ReadableStream({ pull(c) { c.error(new Error("connection reset")); } });
  const res = await PUT(new Request("http://fixture.invalid/api/prep-progress", { method: "PUT", body, duplex: "half" }));
  assert.equal(res.status, 400);
});

// existsSync calls a symlink loop missing, but reading it fails with ELOOP:
// the save must be refused, not written over the link.
test("a saved file that exists but can't be read, such as a symlink loop, is refused and left alone", async t => {
  const root = useRoot(t);
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  const file = path.join(root, "data", "prep-progress.json");
  try {
    fs.symlinkSync("prep-progress.json", file);
  } catch (err) {
    if (err.code === "EPERM" || err.code === "EACCES") {
      t.skip("this account cannot create a symlink (Windows without Developer Mode)");
      return;
    }
    throw err;
  }
  const res = await put(fullLists(1));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /could not be read/);
  assert.equal(fs.readlinkSync(file), "prep-progress.json");
});

// The size limit sits on top of the revision check: a save from another tab's
// older state is a 409 with the newer progress, whatever the size of the state
// it carries, as long as the body fits under the upload cap (over that it is a
// 413, read before the revision). Either way the file stays as the newer save
// left it.
test("a stale revision is a 409 before the size limit applies, and nothing is written", async t => {
  const root = useRoot(t);
  seed(root, fullLists(1));
  const file = path.join(root, "data", "prep-progress.json");
  const stale = await (await GET()).json();
  const newer = await (await GET()).json();
  newer.tasks["fictional-co-0"][0].done = true;
  assert.equal((await put(newer)).status, 200);
  const onDisk = fs.readFileSync(file, "utf8");

  const res = await put({ ...fullLists(2), revision: stale.revision });
  assert.equal(res.status, 409);
  const answer = await res.json();
  assert.equal(answer.tasks["fictional-co-0"][0].done, true);
  assert.equal(fs.readFileSync(file, "utf8"), onDisk);

  const huge = { ...fullLists(48, CJK), revision: stale.revision };
  assert.ok(progressBytes(huge) > PROGRESS_STATE_MAX_BYTES && Buffer.byteLength(JSON.stringify(huge)) < PROGRESS_MAX_BYTES);
  assert.equal((await put(huge)).status, 409);
  assert.equal(fs.readFileSync(file, "utf8"), onDisk);
});

// The write budget comes from the file as it is when the write happens, not as
// it was when the request started: a grandfathered file replaced by a small one
// while a big body uploads must not let that body through.
test("a revisionless save is sized against the state on disk at write time", async t => {
  const root = useRoot(t);
  const file = path.join(root, "data", "prep-progress.json");
  const legacy = fullLists(50, CJK);
  assert.ok(progressBytes(legacy) > PROGRESS_STATE_MAX_BYTES);
  seed(root, legacy);
  const big = JSON.stringify(fullLists(50, CJK));
  assert.ok(Buffer.byteLength(big) > PROGRESS_STATE_MAX_BYTES);
  const bytes = new TextEncoder().encode(big);
  let release;
  const gate = new Promise(r => { release = r; });
  const body = new ReadableStream({
    async pull(c) {
      c.enqueue(bytes.subarray(0, 1024));
      await gate;
      c.enqueue(bytes.subarray(1024));
      c.close();
    },
  });
  const pending = PUT(new Request("http://fixture.invalid/api/prep-progress", { method: "PUT", body, duplex: "half" }));
  await new Promise(r => setTimeout(r, 50));
  const small = JSON.stringify({ ticks: {}, tasks: { a: [{ id: "x", text: "small", done: false }] } }, null, 2);
  fs.writeFileSync(file, small);
  release();
  const res = await pending;
  assert.equal(res.status, 413);
  assert.equal(fs.readFileSync(file, "utf8"), small);
});
