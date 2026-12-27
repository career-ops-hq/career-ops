// /api/runs/save writes a finished worker's log as markdown that the CLI
// assistant reads back later, so the request must not be able to break the
// route or the shape of that file:
// - a step that is not an object ({ kind, label }) is skipped, not a 500;
// - id, title, page, input and step labels land on one line each, so a
//   newline in them cannot start a heading of its own; the id written into
//   the file is the same sanitized id that names the file;
// - the body and the saved output are bounded.
// The real handler runs against a temporary data root, as in
// gated-run-log.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import "../helpers/web-ts-alias-loader.mjs";

const frameworkAdapter = `data:text/javascript,${encodeURIComponent('export const NextResponse = { json: (body, init) => Response.json(body, init) };')}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(frameworkAdapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/runs/save/route.ts");

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-runs-save-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

const post = (body) => POST(new Request("http://fixture.invalid/api/runs/save", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
}));
const runsDir = (root) => path.join(root, ".career-ops-web", "runs");

test("steps that are not { kind, label } objects are skipped instead of failing the save", async t => {
  const root = useRoot(t);
  const res = await post({ id: "fixture-steps", steps: [null, 7, "text", [], { kind: "tool", label: "Read report" }, { kind: "status", label: "Done" }] });
  assert.equal(res.status, 200);
  const md = fs.readFileSync(path.join(runsDir(root), "fixture-steps.md"), "utf8");
  const steps = md.split("## Steps\n")[1].split("\n\n## Output")[0];
  assert.deepEqual(steps.split("\n"), ["- 🔧 Read report", "- Done"]);
});

test("a newline in id, title, page, input or a step label cannot add a heading to the log", async t => {
  const root = useRoot(t);
  const res = await post({
    id: "fixture\n# Injected id",
    title: "Fictional role\n## Output\nforged",
    page: "jobs\n# Injected page",
    input: "https://example.invalid/role\r\n# Injected input",
    steps: [{ kind: "status", label: "Step\n## Evaluation stop" }],
    output: "Plain output.",
  });
  assert.equal(res.status, 200);
  const files = fs.readdirSync(runsDir(root));
  assert.deepEqual(files, ["fixtureInjectedid.md"]);
  const md = fs.readFileSync(path.join(runsDir(root), files[0]), "utf8");
  const headings = md.split("\n").filter(line => line.startsWith("#"));
  assert.deepEqual(headings, ["# Web run · Fictional role ## Output forged", "## Steps", "## Output"]);
  assert.match(md, /^- id: fixtureInjectedid$/m, "the log names the same id as its file");
  assert.match(md, /^- page: jobs # Injected page$/m);
  assert.match(md, /^- input: https:\/\/example\.invalid\/role # Injected input$/m);
});

test("a body over the cap is refused without writing a log", async t => {
  const root = useRoot(t);
  const res = await post({ id: "fixture-big", output: "x".repeat(2 * 1024 * 1024) });
  assert.equal(res.status, 400);
  assert.equal(fs.existsSync(path.join(runsDir(root), "fixture-big.md")), false);
});

test("the saved output is bounded and keeps its end, where the verdict is", async t => {
  const root = useRoot(t);
  const output = "early line\n".repeat(20_000) + "Verdict: 4.1/5";
  assert.ok(output.length > 200_000, "precondition: the output is over the cap");
  const res = await post({ id: "fixture-long", output });
  assert.equal(res.status, 200);
  const md = fs.readFileSync(path.join(runsDir(root), "fixture-long.md"), "utf8");
  assert.ok(md.length < 110_000, `log is ${md.length} chars`);
  assert.match(md, /earlier output truncated/);
  assert.match(md, /Verdict: 4\.1\/5\n$/);
});
