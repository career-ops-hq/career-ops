import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "../helpers/web-ts-alias-loader.mjs";
import { SKIP_REASONS_FILE, cleanSkipReason, loadSkipPicks, saveSkipReason } from "../../src/lib/skip-reasons.mjs";

const adapter = `data:text/javascript,${encodeURIComponent('export const NextResponse = { json: (body, init) => Response.json(body, init) };')}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/inbox/skip/route.ts");
const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
const picks = [{ id: "salary_too_low", label: "Salary too low" }, { id: "company_culture", label: "Company culture" }];
const alpha = "https://example.com/fixture-alpha";
const beta = "https://example.com/fixture-beta";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-skip-reason-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(root, "data/pipeline.md"), `## Pending\n- [ ] ${alpha} | Fixture Alpha | Engineer\n- [ ] ${beta} | Fixture Beta | Designer\n`);
  const file = path.join(root, SKIP_REASONS_FILE);
  return { root, file, entries: () => fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
}

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test("the quick picks are the ids and labels the core lists", () => {
  const ids = [...fs.readFileSync(path.join(codeRoot, "templates/discard-reasons.yml"), "utf8").matchAll(/^\s+- id: (\S+)/gm)].map((m) => m[1]);
  const loaded = loadSkipPicks(codeRoot);
  assert.deepEqual(loaded.map((p) => p.id), ids);
  assert.ok(loaded.every((p) => p.label));
});

test("a missing or malformed list gives no picks", (t) => {
  const { root } = fixture(t);
  assert.deepEqual(loadSkipPicks(root), []);
  fs.mkdirSync(path.join(root, "templates"));
  fs.writeFileSync(path.join(root, "templates/discard-reasons.yml"), "reasons: [\n");
  assert.deepEqual(loadSkipPicks(root), []);
});

test("a click is stored apart from the user's words, and an unknown id is dropped", () => {
  assert.deepEqual(
    cleanSkipReason({ text: " Agency,\n not a product  company ", picks: ["company_culture", "made_up", 7], company: "Fixture Alpha", role: "Engineer" }, picks),
    { text: "Agency, not a product company", picks: ["company_culture"], company: "Fixture Alpha", role: "Engineer" },
  );
  for (const none of [null, [], "text", {}, { text: "  ", picks: ["made_up"] }, { text: 5 }]) assert.equal(cleanSkipReason(none, picks), null);
});

test("saving again replaces a posting's reason, and other lines stay as they are", async (t) => {
  const { root, file, entries } = fixture(t);
  const save = (url, text) => saveSkipReason(root, url, text && { text, picks: [], company: "", role: "" }, { today: "2026-12-28", write });
  await save(alpha, "first");
  await save(beta, "other");
  fs.appendFileSync(file, "not json");
  await save(alpha, "second");
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 3);
  assert.equal(JSON.parse(lines[0]).text, "other");
  assert.equal(lines[1], "not json");
  assert.equal(JSON.parse(lines[2]).text, "second");
  fs.rmSync(file);
  await save(alpha, "again");
  await save(alpha, null);
  assert.deepEqual(entries(), []);
});

test("writes at the same time all land", async (t) => {
  const { root, entries } = fixture(t);
  const urls = Array.from({ length: 8 }, (_, i) => `https://example.com/${i}`);
  await Promise.all(urls.map((url) => saveSkipReason(root, url, { text: "same time", picks: [], company: "", role: "" }, { today: "2026-12-28", write })));
  assert.deepEqual(entries().map((e) => e.url).sort(), urls);
});

test("removing a reason waits for the lock only when that posting has one", async (t) => {
  const { root, file, entries } = fixture(t);
  await saveSkipReason(root, alpha, { text: "x", picks: [], company: "", role: "" }, { today: "2026-12-28", write });
  fs.mkdirSync(path.join(path.dirname(file), ".lock"));
  const remove = (url) => saveSkipReason(root, url, null, { today: "2026-12-28", write, timeoutMs: 100 });
  await remove(beta);
  await assert.rejects(remove(alpha));
  assert.equal(entries().length, 1);
});

test("a file that cannot be read is not overwritten", async (t) => {
  const { root, file } = fixture(t);
  fs.mkdirSync(file, { recursive: true });
  await assert.rejects(saveSkipReason(root, alpha, { text: "x", picks: [], company: "", role: "" }, { today: "2026-12-28", write: () => assert.fail("wrote") }));
});

test("the route saves with the skip, and undo removes both", async (t) => {
  const { root, file, entries } = fixture(t);
  const previous = process.env.CAREER_OPS_ROOT;
  const previousCode = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = previous;
    if (previousCode === undefined) delete process.env.CAREER_OPS_CODE_ROOT; else process.env.CAREER_OPS_CODE_ROOT = previousCode;
  });
  t.mock.method(console, "error", () => {});
  const post = async (body) => (await POST(new Request("http://127.0.0.1/api/inbox/skip", { method: "POST", body: JSON.stringify(body) }))).json();
  const pipeline = () => fs.readFileSync(path.join(root, "data/pipeline.md"), "utf8");

  // A plain skip and its undo leave no file behind.
  assert.equal((await post({ url: beta, done: true })).ok, true);
  assert.equal((await post({ url: beta, done: false })).ok, true);
  assert.equal(fs.existsSync(path.dirname(file)), false);

  const reason = { text: "Agency", picks: ["salary_too_low"], company: "Fixture Alpha", role: "Engineer" };
  const saved = await post({ url: alpha, done: true, reason });
  assert.equal(saved.reasonFailed, undefined);
  const [entry] = entries();
  assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual({ ...entry, date: "" }, { url: alpha, date: "", ...reason });
  // The same skip sent again without a reason changes no row and keeps the reason.
  await post({ url: alpha, done: true });
  assert.equal(entries().length, 1);

  await post({ url: alpha, done: false });
  assert.deepEqual(entries(), []);
  assert.ok(pipeline().includes(`- [ ] ${alpha}`));

  // A posting that is not in the pipeline stores nothing.
  assert.equal((await post({ url: "https://example.com/none", done: true, reason })).code, "unmatched");
  assert.deepEqual(entries(), []);

  // Requests that arrive together keep their order, so the undo wins.
  await Promise.all([post({ url: alpha, done: true, reason }), post({ url: alpha, done: false })]);
  assert.ok(pipeline().includes(`- [ ] ${alpha}`));
  assert.deepEqual(entries(), []);

  // The stored and the plain spelling of a URL are the same posting.
  const plain = "https://example.com/jobs?q=[one]";
  const escaped = "https://example.com/jobs?q=\\[one\\]";
  fs.appendFileSync(path.join(root, "data/pipeline.md"), `- [ ] ${escaped} | Fixture Gamma | Analyst\n`);
  await post({ url: escaped, done: true, reason });
  assert.deepEqual(entries().map((e) => e.url), [plain]);
  await post({ url: plain, done: false });
  assert.deepEqual(entries(), []);

  // The row is ticked even when the reason cannot be written, and the answer says so.
  fs.rmSync(file);
  fs.mkdirSync(file);
  const failed = await post({ url: alpha, done: true, reason });
  assert.equal(failed.ok, true);
  assert.equal(failed.reasonFailed, true);
  assert.ok(pipeline().includes(`- [x] ${alpha}`));
});
