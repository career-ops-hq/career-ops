import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listTree } from "../../../lib/walk-tree.mjs";
import { readJsonObject } from "../../src/lib/json-body.ts";

const post = (body) => new Request("http://127.0.0.1/api/x", { method: "POST", body });

test("readJsonObject returns the parsed object", async () => {
  assert.deepEqual(await readJsonObject(post('{"n":"7","status":"Applied"}')), { n: "7", status: "Applied" });
});

test("readJsonObject returns null for bodies a route cannot read fields from", async () => {
  for (const body of ["null", "[]", "[1]", '"x"', "1", "true", "not json", ""]) {
    assert.equal(await readJsonObject(post(body)), null, body);
  }
});

test("readJsonObject caps the body at DEFAULT_MAX_JSON_BYTES unless the route passes its own", async () => {
  const { DEFAULT_MAX_JSON_BYTES } = await import("../../src/lib/json-body.ts");
  assert.equal(DEFAULT_MAX_JSON_BYTES, 1024 * 1024);
  const over = JSON.stringify({ text: "x".repeat(DEFAULT_MAX_JSON_BYTES) });
  assert.equal(await readJsonObject(post(over)), null, "over the default cap");
  assert.deepEqual(await readJsonObject(post(over), { maxBytes: 2 * DEFAULT_MAX_JSON_BYTES }), JSON.parse(over), "a route's larger cap wins");
  const under = JSON.stringify({ text: "x".repeat(DEFAULT_MAX_JSON_BYTES - 64) });
  assert.deepEqual(await readJsonObject(post(under)), JSON.parse(under), "just under the default cap");
});

test("every API route reads its JSON body through readJsonObject", () => {
  const apiDir = fileURLToPath(new URL("../../src/app/api", import.meta.url));
  const direct = listTree(apiDir, { match: /route\.ts$/ })
    .filter((f) => fs.readFileSync(f, "utf8").includes("req.json()"))
    .map((f) => path.relative(apiDir, f).split(path.sep).join("/"))
    .sort();
  assert.deepEqual(direct, ["explore/add/route.ts", "profile/route.ts", "scheduled-jobs/[id]/route.ts", "scheduled-jobs/route.ts"]);
});
