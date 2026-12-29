// The answers panel holds 40 questions, 20,000 characters an answer and 2,000 a
// question, and its save replaces the whole section. What was cut must not be
// lost unannounced.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { MAX_ANSWER_CHARS, MAX_QUESTION_CHARS, MAX_QUESTIONS } from "../../src/lib/apply/questions.mjs";

const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));
const dataRoot = mkdtempSync(join(tmpdir(), "co-answers-limit-"));
const report = join(dataRoot, "reports", "001-acme-2026-12-01.md");
mkdirSync(join(dataRoot, "reports"));
Object.assign(process.env, { CAREER_OPS_CODE_ROOT: codeRoot, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: dataRoot });
after(() => rmSync(dataRoot, { recursive: true, force: true }));
beforeEach(() => writeFileSync(report, "# Acme - Engineer\n\nReport body.\n"));

const { GET, POST } = await import("../../src/app/api/answers/route.ts");
const core = await import(pathToFileURL(join(codeRoot, "application-answers.mjs")).href);

const load = async () => (await GET(new Request("http://127.0.0.1/api/answers?n=1"))).json();
const save = async (questions, extra = {}) => {
  const res = await POST(new Request("http://127.0.0.1/api/answers", { method: "POST", body: JSON.stringify({ n: "1", questions, ...extra }) }));
  return { status: res.status, ...(await res.json()) };
};
const onDisk = () => core.parseApplicationAnswersSection(readFileSync(report, "utf8"))?.freeText ?? [];
const cliSaved = (freeText) => writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), { freeText }));
const list = (count) => Array.from({ length: count }, (_, i) => ({ question: `Question ${i + 1}?`, answer: `Answer ${i + 1}.` }));

for (const [what, stored] of [
  ["a question past the 40th", list(MAX_QUESTIONS + 5)],
  ["the end of a long answer", [{ question: "Why us?", answer: "a".repeat(MAX_ANSWER_CHARS) + "THE END" }]],
  ["the end of a long question", [{ question: "q".repeat(MAX_QUESTION_CHARS) + "THE END", answer: "Yes." }]],
]) {
  test(`saving the page as it loaded keeps ${what}`, async () => {
    cliSaved(stored);
    const before = readFileSync(report, "utf8");
    const { freeText, pastLimit } = await load();
    assert.match(pastLimit, /limit is/, "the page is told, so it can say so before anyone types");
    const res = await save(freeText);
    assert.equal(readFileSync(report, "utf8"), before, `the save answered ${res.status}`);
    assert.equal(res.status, 409);
    assert.match(res.error, /more than this page can show/);
  });
}

test("removing every question the page shows does not remove the ones it could not show", async () => {
  const more = list(MAX_QUESTIONS + 5);
  cliSaved(list(2));
  const early = await load();
  cliSaved(more);
  const before = readFileSync(report, "utf8");
  for (const { revision } of [await load(), early]) {
    const res = await save([], { base: revision, clear: true });
    assert.equal(readFileSync(report, "utf8"), before, `the save answered ${res.status}`);
    assert.equal(res.status, 409);
    assert.match(res.error, /more than this page can show/);
  }
});

for (const [what, sent] of [
  ["more questions than fit", list(MAX_QUESTIONS + 1)],
  ["an answer longer than fits", [{ question: "Why us?", answer: "a".repeat(MAX_ANSWER_CHARS + 1) }]],
  ["a question longer than fits", [{ question: "q".repeat(MAX_QUESTION_CHARS + 1), answer: "Yes." }]],
]) {
  test(`a save with ${what} is refused, not cut`, async () => {
    const res = await save(sent);
    assert.equal(res.status, 400, `kept ${onDisk().length} of ${sent.length}, longest answer ${Math.max(0, ...onDisk().map((q) => q.answer.length))}`);
    assert.match(res.error, /limit is/);
    assert.deepEqual(onDisk(), []);
  });
}

test("a list exactly at the limits is saved in full", async () => {
  const full = list(MAX_QUESTIONS);
  full[0].answer = "a".repeat(MAX_ANSWER_CHARS);
  full[1].question = "q".repeat(MAX_QUESTION_CHARS);
  assert.equal((await save(full)).status, 200);
  assert.deepEqual(onDisk().map((q) => [q.question, q.answer]), full.map((q) => [q.question, q.answer]));
  const { freeText, pastLimit } = await load();
  assert.equal(pastLimit, "");
  assert.equal((await save(freeText)).status, 200, "and the reloaded page saves again");
});

test("the panel turns off Save and Draft when the report holds more than it shows", () => {
  const src = readFileSync(new URL("../../src/components/answers/application-questions.tsx", import.meta.url), "utf8");
  assert.match(src, /setPastLimit\(typeof j\.pastLimit === "string" \? j\.pastLimit : ""\)/);
  assert.equal(src.match(/disabled=\{[^}]*pastLimit !== "" \|\|/g)?.length, 2, "both buttons");
  assert.match(src, /\{pastLimit && \(/, "and says why");
});
