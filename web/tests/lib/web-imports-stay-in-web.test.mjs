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

// Strings, templates, and backslash escapes are matched first and kept, so a
// comment opener inside one of them is not read as a comment.
const KEPT_OR_COMMENT = /(\\[^\n]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

const NAME = String.raw`[\p{ID_Continue}$\u200c\u200d]+`;
const STATIC_IMPORT = new RegExp(
  String.raw`(?:^|\n)\s*(?:import|export)(?:\s+type\b)?\s*(?:(?:${NAME}\s*,\s*)?(?:\{[^{}]*\}|\*(?:\s*as\s+${NAME})?)\s*from\s*|${NAME}\s+from\s*)?["'](\.{1,2}\/[^"']+)["']`,
  "gu",
);

function escapingImports(file, text) {
  const out = [];
  // The clause between import/export and "from" is matched as a clause, so the
  // scan cannot run on through later declarations.
  const code = text.replace(KEPT_OR_COMMENT, (_, kept) => kept ?? " ");
  for (const m of code.matchAll(STATIC_IMPORT)) {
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

test("a commented import and a long run of declarations are not imports", () => {
  const file = path.join(srcRoot, "lib", "x.mjs");
  assert.deepEqual(escapingImports(file, '/*\nimport "../../../outside.mjs";\n*/\n'), []);
  const started = Date.now();
  assert.deepEqual(escapingImports(file, 'export const v = "abc" as string\n'.repeat(8000)), []);
  assert.ok(Date.now() - started < 1000, "the matcher must stay linear");
  assert.notDeepEqual(escapingImports(file, 'export * from "../../../outside.mjs";\n'), []);
  assert.notDeepEqual(escapingImports(file, 'import type {\n  A,\n} from "../../../outside.mjs";\n'), []);
});

test("a non-ASCII binding name does not hide an import that leaves web/", () => {
  const file = path.join(srcRoot, "lib", "x.mjs");
  for (const source of ['import café from "../../../outside.mjs";', 'import * as café from "../../../outside.mjs";', 'import x, * as ñ from "../../../outside.mjs";']) {
    assert.notDeepEqual(escapingImports(file, source), [], source);
  }
  assert.deepEqual(escapingImports(file, 'import café from "./core/outside.mjs";'), []);
});

test("a block comment counts as whitespace wherever it opens", () => {
  const file = path.join(srcRoot, "lib", "x.mjs");
  assert.notDeepEqual(escapingImports(file, 'import /* shared helper */ "../../../outside.mjs";'), []);
  assert.notDeepEqual(escapingImports(file, 'import { a } /* why */ from "../../../outside.mjs";'), []);
  assert.notDeepEqual(escapingImports(file, 'const u = "/*";\nimport "../../../outside.mjs";\nconst v = "*/";'), []);
  assert.deepEqual(escapingImports(file, 'export const n = 0; /*\nimport "../../../outside.mjs";\n*/'), []);
});
