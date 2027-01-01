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
  // It wins over the data root, so an exported value would send the POST below to the real file.
  CAREER_OPS_PORTALS: file,
});
after(() => rmSync(dataRoot, { recursive: true, force: true }));

const { POST } = await import("../../src/app/api/portals/route.ts");
const { patchPortalFiltersText } = await import("../../src/lib/portals-config.mjs");

const titles = (count) => Array.from({ length: count }, (_, i) => `Job Title ${i + 1}`);

test("adding a title to a list of 30 keeps all 31", async () => {
  writeFileSync(file, yaml.dump({ title_filter: { positive: titles(30), negative: ["Intern"] }, tracked_companies: [] }));
  const roles = [...titles(30), "The New One"];
  const res = await POST(new Request("http://127.0.0.1/api/portals", { method: "POST", body: JSON.stringify({ roles }) }));
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, roles: 31 }]);
  const saved = yaml.load(readFileSync(file, "utf8"));
  assert.deepEqual(saved.title_filter, { positive: roles, negative: ["Intern"] });
});

test("a list as long as the request limit allows is written into every shape of the file", () => {
  // Longer than the number of arguments one call can take.
  const roles = Array.from({ length: 150_000 }, (_, i) => i.toString(36));
  for (const source of [
    "tracked_companies: []\n",
    "title_filter:\n  negative:\n    - Intern\n",
    "title_filter:\n  positive:\n    - Old\n  negative:\n    - Intern\n",
  ]) {
    const text = patchPortalFiltersText(source, roles, undefined);
    assert.notEqual(text, null, source);
    assert.equal(yaml.load(text).title_filter.positive.length, roles.length, source);
  }
});
