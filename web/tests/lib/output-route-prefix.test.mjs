// GET /api/output?file=<folder>/<path> serves a file from one of its own
// folders (output/, interview-prep/) and answers 403 for any other folder.
// The folder is looked up by name, so a name every object inherits
// (constructor, __proto__, toString, ...) must be refused as unknown, not
// resolved to an Object.prototype member and crash into a 500.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import "../helpers/web-ts-alias-loader.mjs";

// Required core CI installs root dependencies only, without Next. The route
// imports NextRequest for its type; the handler reads only req.nextUrl.
const frameworkAdapter = `data:text/javascript,${encodeURIComponent("export class NextRequest extends Request { get nextUrl() { return new URL(this.url); } }")}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(frameworkAdapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { GET } = await import("../../src/app/api/output/route.ts");
const { NextRequest } = await import("next/server");

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-output-prefix-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

const get = (file) => GET(new NextRequest(`http://fixture.invalid/api/output?file=${encodeURIComponent(file)}`));

test("a folder name inherited from Object.prototype is refused with 403", async t => {
  useRoot(t);
  for (const file of ["constructor/a.md", "__proto__/a.md", "toString/a.md", "hasOwnProperty/a.md", "valueOf/a.md"]) {
    const res = await get(file);
    assert.equal(res.status, 403, file);
  }
});

test("the route's own folders still serve their files", async t => {
  const root = useRoot(t);
  fs.mkdirSync(path.join(root, "output"), { recursive: true });
  fs.writeFileSync(path.join(root, "output", "fixture.md"), "# Fixture\n");
  const res = await get("output/fixture.md");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "# Fixture\n");
  assert.equal((await get("reports/fixture.md")).status, 403);
});
