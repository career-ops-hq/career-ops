// POST /api/portals replaces title_filter.positive, so a title it does not write
// is one the user loses. The card they confirm lists every title sent.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import "../helpers/web-ts-alias-loader.mjs";

const dataRoot = mkdtempSync(join(tmpdir(), "co-portals-titles-"));
const file = join(dataRoot, "portals.yml");
Object.assign(process.env, {
  CAREER_OPS_CODE_ROOT: fileURLToPath(new URL("../../../", import.meta.url)),
  CAREER_OPS_ROOT: dataRoot,
  CAREER_OPS_DATA_DIR: dataRoot,
});
after(() => rmSync(dataRoot, { recursive: true, force: true }));

const { POST } = await import("../../src/app/api/portals/route.ts");

const titles = (count) => Array.from({ length: count }, (_, i) => `Job Title ${i + 1}`);

test("adding a title to a list of 30 keeps all 31", async () => {
  writeFileSync(file, yaml.dump({ title_filter: { positive: titles(30), negative: ["Intern"] }, tracked_companies: [] }));
  const roles = [...titles(30), "The New One"];
  const res = await POST(new Request("http://127.0.0.1/api/portals", { method: "POST", body: JSON.stringify({ roles }) }));
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, roles: 31 }]);
  const saved = yaml.load(readFileSync(file, "utf8"));
  assert.deepEqual(saved.title_filter, { positive: roles, negative: ["Intern"] });
});
