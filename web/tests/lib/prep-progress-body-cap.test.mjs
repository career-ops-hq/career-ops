// /api/prep-progress receives the whole progress object on every edit, so its
// body cap is sized from the route's own limits (200 tasks of up to 300
// characters per company) rather than the 1 MiB default: twenty full company
// lists still save, and a body past the cap is refused without a write.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const { PUT } = await import("../../src/app/api/prep-progress/route.ts");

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
const fullLists = (companies) => {
  const tasks = {};
  for (let c = 0; c < companies; c++) {
    tasks[`fictional-co-${c}`] = Array.from({ length: 200 }, (_, i) => ({ id: `t${c}-${i}`.padEnd(40, "0"), text: "Practice the system design round.".padEnd(300, "."), done: false }));
  }
  return { ticks: {}, tasks };
};

test("twenty full task lists save although the body is over 1 MiB", async t => {
  const root = useRoot(t);
  const body = JSON.stringify(fullLists(20));
  assert.ok(Buffer.byteLength(body) > 1024 * 1024);
  const res = await put(body);
  assert.equal(res.status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "prep-progress.json"), "utf8"));
  assert.equal(Object.keys(saved.tasks).length, 20);
});

test("a body over 2 MiB is refused without writing", async t => {
  const root = useRoot(t);
  const body = JSON.stringify(fullLists(30));
  assert.ok(Buffer.byteLength(body) > 2 * 1024 * 1024);
  const res = await put(body);
  assert.equal(res.status, 400);
  assert.equal(fs.existsSync(path.join(root, "data", "prep-progress.json")), false);
});
