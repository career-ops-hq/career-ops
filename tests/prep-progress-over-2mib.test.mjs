import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../web/tests/helpers/web-ts-alias-loader.mjs";

const { GET, PUT } = await import("../web/src/app/api/prep-progress/route.ts");

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-prep-large-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

const fullLists = (companies) => ({
  ticks: {},
  tasks: Object.fromEntries(Array.from({ length: companies }, (_, c) => [
    `fictional-co-${c}`,
    Array.from({ length: 200 }, (_, i) => ({
      id: `t${c}-${i}`.padEnd(40, "0"),
      text: "Practice the system design round.".padEnd(300, "."),
      done: false,
    })),
  ])),
});

const put = (body) => PUT(new Request("http://fixture.invalid/api/prep-progress", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
}));

test("a saved prep progress state over 2 MiB can be loaded and saved again", async (t) => {
  const root = useRoot(t);
  const progress = fullLists(30);
  const file = path.join(root, "data", "prep-progress.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(progress));
  assert.ok(Buffer.byteLength(JSON.stringify(progress)) > 2 * 1024 * 1024);

  const loadedResponse = await GET();
  assert.equal(loadedResponse.status, 200);
  const loaded = await loadedResponse.json();
  assert.equal(Object.keys(loaded.tasks).length, 30);
  loaded.ticks["edited task"] = true;

  const savedResponse = await put(loaded);
  assert.equal(savedResponse.status, 200, await savedResponse.text());
});
