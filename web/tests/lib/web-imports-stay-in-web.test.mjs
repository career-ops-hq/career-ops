import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { walkTree } from "../../../lib/walk-tree.mjs";

const webRoot = fileURLToPath(new URL("../..", import.meta.url));
const srcRoot = path.join(webRoot, "src");

function sources(dir) {
  return walkTree(dir).filter((file) => /\.(mjs|ts|tsx)$/.test(file));
}

function escapingImports(file, text) {
  const out = [];
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s(?:(?:[^;"']|["'][^"'\n]*["']\s+as\s)*?from\s+)?["'](\.{1,2}\/[^"']+)["']/g)) {
    const target = path.resolve(path.dirname(file), m[1]);
    if (path.relative(webRoot, target).startsWith("..")) out.push(m[1]);
  }
  return out;
}

// next build bundles web/ only. A static import that climbs out of web/ runs
// under node --test, which finds the repo-root file, and fails the production
// build with "Module not found".
test("no static import in web/src leaves web/", () => {
  const escaping = [];
  for (const file of sources(srcRoot)) {
    for (const spec of escapingImports(file, readFileSync(file, "utf8"))) escaping.push(`${path.relative(webRoot, file)} -> ${spec}`);
  }
  assert.deepEqual(escaping, []);
});

test("the check flags an import that leaves web/ and passes one that stays", () => {
  const file = path.join(srcRoot, "lib", "x.mjs");
  assert.notDeepEqual(escapingImports(file, 'import { loadYaml } from "../../../lib/yaml-document.mjs";\n'), []);
  assert.deepEqual(escapingImports(file, 'import { loadYaml } from "./core/yaml-document.mjs";\n'), []);
  assert.notDeepEqual(escapingImports(file, 'import "../../../lib/yaml-document.mjs";\n'), []);
});

test("a quoted import name does not hide an import that leaves web/", () => {
  const file = path.join(srcRoot, "lib", "x.mjs");
  assert.notDeepEqual(escapingImports(file, 'import { "foo-bar" as foo } from "../../../outside.mjs";\n'), []);
});
