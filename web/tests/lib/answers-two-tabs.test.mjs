// The answers panel saves its whole list. A page that loaded before another tab
// (or the CLI) saved must not replace answers it never showed.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

// No AI tool runs here: the planner answers with what globalThis.__planner returns.
// The route's writer is the real one; globalThis.__starting runs just before it starts, and
// globalThis.__written before the route hears it finished.
const stubs = {
  "node:child_process": `import * as real from "node:child_process";
    export const execFile = (file, args, opts, done) => {
      globalThis.__starting?.(args);
      return real.execFile(file, args, opts, async (...result) => {
        await globalThis.__written?.(args);
        done(...result);
      });
    };`,
  "@/lib/clis": `export const resolveCli = () => ({ spec: {}, binPath: "/fixture/never-run" });`,
  "@/lib/apply/planner": `export const runPlanner = async () => ({ buf: JSON.stringify(await globalThis.__planner()), code: 0, signal: null });`,
};
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify(stubs)};
    if (Object.hasOwn(stubs, specifier) && !context.parentURL?.startsWith("data:")) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));
const dataRoot = mkdtempSync(join(tmpdir(), "co-answers-tabs-"));
const report = join(dataRoot, "reports", "001-acme-2026-12-01.md");
mkdirSync(join(dataRoot, "reports"));
Object.assign(process.env, { CAREER_OPS_CODE_ROOT: codeRoot, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: dataRoot });
after(() => rmSync(dataRoot, { recursive: true, force: true }));
beforeEach(() => {
  globalThis.__starting = undefined;
  globalThis.__written = undefined;
  writeFileSync(report, "# Acme - Engineer\n\nReport body.\n");
});

const { GET, POST } = await import("../../src/app/api/answers/route.ts");
const core = await import(pathToFileURL(join(codeRoot, "application-answers.mjs")).href);

const load = async () => (await GET(new Request("http://127.0.0.1/api/answers?n=1"))).json();
const save = async (questions, base, extra = {}) => {
  const res = await POST(new Request("http://127.0.0.1/api/answers", { method: "POST", body: JSON.stringify({ n: "1", questions, base, ...extra }) }));
  return { status: res.status, ...(await res.json()) };
};
const saved = async () => (await load()).freeText.map((q) => [q.question, q.answer]);
const WHY = { question: "Why us?", answer: "The product." };
const WHEN = { question: "When can you start?", answer: "In March." };

test("a second tab's save does not replace the first tab's answers", async () => {
  const [one, two] = [await load(), await load()];
  assert.equal((await save([WHY], one.revision)).status, 200);
  const refused = await save([WHEN], two.revision);
  assert.equal(refused.status, 409);
  assert.equal(refused.code, "answers-changed");
  assert.deepEqual(await saved(), [["Why us?", "The product."]]);

  const again = await load();
  assert.equal((await save([...again.freeText, WHEN], again.revision)).status, 200, "a reloaded page saves");
  assert.equal((await saved()).length, 2);
});

test("one tab can save again and again", async () => {
  let { revision } = await load();
  for (const answer of ["one", "two", "three\n\nwith a second paragraph", "  spaces around  ", ""]) {
    const res = await save([{ question: "Why us?", answer }, WHEN], revision);
    assert.equal(res.status, 200, JSON.stringify(answer));
    assert.equal(res.revision, (await load()).revision, "the reply names what the report holds");
    revision = res.revision;
  }
});

test("a retry after a lost reply is not a conflict", async () => {
  const { revision } = await load();
  const list = [{ question: "Why us?", answer: "First line\n\n- a point\n> quoted" }, { question: "Anything else?", answer: "" }];
  assert.equal((await save(list, revision)).status, 200);
  assert.equal((await save(list, revision)).status, 200);
});

test("answers the CLI saved meanwhile are kept", async () => {
  const { revision } = await load();
  writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), { state: "submitted", freeText: [WHY] }));
  const before = readFileSync(report, "utf8");
  assert.equal((await save([WHEN], revision)).status, 409);
  assert.equal(readFileSync(report, "utf8"), before);
});

const cliSaves = (freeText) =>
  writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), { state: "submitted", freeText }));

test("answers the CLI saves right after this one are not taken for this page's own", async () => {
  const { revision } = await load();
  globalThis.__written = () => {
    globalThis.__written = undefined;
    cliSaves([WHEN]);
  };
  const first = await save([WHY], revision);
  assert.equal(first.status, 200);
  assert.equal((await save([WHY, { question: "Anything else?", answer: "No." }], first.revision)).status, 409);
  assert.deepEqual(await saved(), [["When can you start?", "In March."]]);
});

test("what the CLI saves between the route's check and its write is kept", async () => {
  for (const first of [[], [WHY]]) {
    for (const snapshot of [{ freeText: [{ ...WHY, answer: "The team." }] }, { freeText: first, files: [{ field: "Resume", path: "cv.pdf" }] }]) {
      writeFileSync(report, "# Acme - Engineer\n\nReport body.\n");
      if (first.length) cliSaves(first);
      const { revision } = await load();
      let kept;
      globalThis.__starting = () => {
        globalThis.__starting = undefined;
        writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), { state: "submitted", ...snapshot }));
        kept = readFileSync(report, "utf8");
      };
      const res = await save([WHEN], revision);
      assert.equal(res.status, 409, JSON.stringify(snapshot));
      assert.equal(res.code, "answers-changed");
      assert.equal(readFileSync(report, "utf8"), kept);
    }
  }
});

test("drafts go back to the page when the CLI saves just before the write", async () => {
  globalThis.__starting = () => cliSaves([WHY]);
  const res = await draft([BLANK], (await load()).revision);
  assert.equal(res.status, 409);
  assert.equal(res.questions[0].answer, "Drafted.");
  assert.deepEqual(await saved(), [["Why us?", "The product."]]);
});

test("a CLI change past the panel's limits is a change", async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ question: `Question ${i + 1}`, answer: "Yes." }));
  const long = "word ".repeat(4_100).trim();
  for (const [before, after] of [
    [many, [...many, WHY]],
    [[{ ...WHY, answer: long }], [{ ...WHY, answer: `${long} and more` }]],
  ]) {
    cliSaves(before);
    const { revision, freeText } = await load();
    cliSaves(after);
    const kept = readFileSync(report, "utf8");
    assert.equal((await save([...freeText.slice(1), WHEN], revision)).status, 409);
    assert.equal(readFileSync(report, "utf8"), kept);
  }
});

test("files-only initialization permits the first question save without reloading", async () => {
  const { revision } = await load();
  assert.equal(revision, "");
  writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), {
    state: "submitted", files: [{ field: "Resume", path: "output/synthetic-cv.pdf" }],
  }));
  const result = await save([WHY], revision);
  assert.equal(result.status, 200);
  const snapshot = core.parseApplicationAnswersSection(readFileSync(report, "utf8"));
  assert.deepEqual(snapshot.freeText, [WHY]);
  assert.equal(snapshot.files[0].path, "output/synthetic-cv.pdf");
  assert.equal(snapshot.state, "submitted");
});

test("other answer groups the CLI saves do not count as changed answers", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), { state: "submitted", freeText: [WHY], files: [{ label: "Resume", file: "cv.pdf" }] }));
  assert.equal((await save([WHY, WHEN], revision)).status, 200);
  assert.match(readFileSync(report, "utf8"), /cv\.pdf/);
});

test("a retry matches answers the core stores differently, also in a CRLF report", async () => {
  for (const text of ["# Acme - Engineer\n\nReport body.\n", "# Acme - Engineer\r\n\r\nReport body.\r\n"]) {
    writeFileSync(report, text);
    const { revision } = await load();
    const list = [{ question: "Why us?", answer: "Not recorded." }, { question: "What did you build?", answer: "One\r\nTwo" }];
    const first = await save(list, revision);
    assert.equal(first.status, 200);
    assert.equal(first.revision, (await load()).revision);
    assert.equal((await save(list, revision)).status, 200);
  }
});

test("a question spaced differently by hand does not block the edit after an unchanged save", async () => {
  await save([WHY], (await load()).revision);
  writeFileSync(report, readFileSync(report, "utf8").replace("Why us?", "Why  us?"));
  const page = await load();
  assert.equal(page.freeText[0].question, "Why  us?");
  const same = await save(page.freeText, page.revision);
  assert.equal(same.status, 200);
  assert.match(readFileSync(report, "utf8"), /Why  us\?/, "the core leaves an unchanged section alone");
  assert.equal((await save([{ ...page.freeText[0], answer: "The team." }], same.revision)).status, 200);
});

test("a slow save on one report does not hold up another", async () => {
  const other = join(dataRoot, "reports", "002-harbor-2026-12-02.md");
  writeFileSync(other, "# Harbor - Analyst\n");
  let release;
  let started;
  const slow = new Promise((resolve) => { started = resolve; });
  globalThis.__written = (args) => {
    if (!args.includes(report)) return undefined;
    started();
    return new Promise((resolve) => { release = resolve; });
  };
  const first = save([WHY], (await load()).revision);
  await slow;
  const second = await Promise.race([
    save([WHEN], undefined, { n: "2" }).then((r) => r.status),
    new Promise((resolve) => { setTimeout(resolve, 10_000, "held up").unref(); }),
  ]);
  release();
  assert.equal(second, 200);
  assert.equal((await first).status, 200);
});

const BLANK = { question: "What did you build?", answer: "" };
const draft = (questions, base, during = async () => {}, value = "Drafted.") => {
  globalThis.__planner = async () => {
    await during();
    return { q0: { value, needs_confirmation: false } };
  };
  return save(questions, base, { draft: true, cliId: "claude" });
};

test("a draft saves, and the page can save again after it", async () => {
  const res = await draft([WHY, BLANK], (await load()).revision);
  assert.equal(res.status, 200);
  assert.equal(res.drafted, 1);
  assert.equal(res.revision, (await load()).revision);
  assert.equal((await save([WHY, { ...BLANK, answer: "Edited." }], res.revision)).status, 200);
});

test("answers saved while a draft runs are kept, and the drafts go back to the page", async () => {
  const { revision } = await load();
  const res = await draft([BLANK], revision, () => save([WHY], revision));
  assert.equal(res.status, 409);
  assert.equal(res.questions[0].answer, "Drafted.");
  assert.deepEqual(await saved(), [["Why us?", "The product."]]);
});

test("answers the CLI adds past the panel's limits while a draft runs are kept, and the drafts go back", async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ question: `Question ${i + 1}`, answer: "Yes." }));
  for (const withBase of [true, false]) {
    writeFileSync(report, "# Acme - Engineer\n\nReport body.\n");
    const { revision } = await load();
    let kept;
    const res = await draft([BLANK], withBase ? revision : undefined, () => {
      cliSaves(many);
      kept = readFileSync(report, "utf8");
    });
    assert.equal(res.status, 409, `base sent: ${withBase}`);
    assert.equal(res.questions[0].answer, "Drafted.");
    assert.equal(readFileSync(report, "utf8"), kept);
  }
});

test("drafts go back to the page when the core refuses the write", async () => {
  cliSaves([WHY]);
  writeFileSync(report, readFileSync(report, "utf8").replace("### Free-text answers", "My own note.\n\n### Free-text answers"));
  const before = readFileSync(report, "utf8");
  const res = await draft([WHY, BLANK], (await load()).revision);
  assert.equal(res.status, 500);
  assert.match(res.error, /could not save/);
  assert.equal(res.questions[1].answer, "Drafted.");
  assert.equal(readFileSync(report, "utf8"), before);
});

test("a draft longer than the panel holds goes back to the page unsaved", async () => {
  const before = readFileSync(report, "utf8");
  const long = "word ".repeat(5_000).trim();
  const res = await draft([BLANK], (await load()).revision, undefined, long);
  assert.equal(res.status, 500);
  assert.match(res.error, /nothing was saved: .*limit is 20000/);
  assert.equal(res.questions[0].answer, long, "so it can be shortened there");
  assert.equal(readFileSync(report, "utf8"), before);
});

test("a draft is not started from answers the report no longer holds", async () => {
  const { revision } = await load();
  await save([WHY], revision);
  const res = await draft([BLANK], revision, () => assert.fail("the planner must not run"));
  assert.equal(res.status, 409);
});

test("a draft after a lost reply is saved", async () => {
  const { revision } = await load();
  await save([WHY, BLANK], revision);
  assert.equal((await draft([WHY, BLANK], revision)).status, 200);
});

test("a report that lost its saved answers takes them back from an open page", async () => {
  const { revision } = await save([WHY], (await load()).revision);
  writeFileSync(report, "# Acme - Engineer\n\nEvaluated again.\n");
  assert.equal((await save([WHY, WHEN], revision)).status, 200);
  assert.equal((await saved()).length, 2);
});

test("the panel sends the revision it loaded and takes the new one from each reply", () => {
  const src = readFileSync(new URL("../../src/components/answers/application-questions.tsx", import.meta.url), "utf8");
  assert.match(src, /JSON\.stringify\(\{ n, questions: sent, base: base\.current,/);
  assert.equal(src.match(/base\.current = .*j\.revision/g)?.length, 2);
});

test("of two saves sent together, one is refused", async () => {
  const { revision } = await load();
  const codes = (await Promise.all([save([WHY], revision), save([WHEN], revision)])).map((r) => r.status);
  assert.deepEqual(codes.sort(), [200, 409]);
  assert.equal((await saved()).length, 1);
});

test("removing the final loaded question persists and preserves every other answer group", async () => {
  const snapshot = {
    state: "submitted",
    freeText: [WHY],
    selections: [{ question: "Work authorization", selection: "Yes" }],
    fieldValues: [{ question: "Notice period", answer: "30 days" }],
    files: [{ field: "Resume", path: "output/synthetic-cv.pdf", version: "v3" }],
  };
  writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), snapshot));
  const page = await load();
  const before = core.parseApplicationAnswersSection(readFileSync(report, "utf8"));
  const result = await save(page.freeText.filter((_, i) => i !== 0), page.revision, { clear: true });
  assert.equal(result.status, 200);
  assert.deepEqual(result.questions, []);
  assert.deepEqual(await saved(), []);
  assert.equal(result.revision, (await load()).revision);
  const after = core.parseApplicationAnswersSection(readFileSync(report, "utf8"));
  for (const group of ["selections", "fieldValues", "files", "state"]) {
    assert.deepEqual(after[group], before[group], group);
  }
});

test("retrying a completed clear succeeds without invoking the writer", async () => {
  cliSaves([WHY]);
  const page = await load();
  const cleared = await save([], page.revision, { clear: true });
  assert.equal(cleared.status, 200);
  const before = readFileSync(report, "utf8");
  globalThis.__starting = () => assert.fail("a completed clear must not write again");
  const retried = await save([], page.revision, { clear: true, state: "filled" });
  assert.equal(retried.status, 200);
  assert.equal(retried.revision, cleared.revision);
  assert.deepEqual(retried.questions, []);
  assert.equal(readFileSync(report, "utf8"), before);
});

test("concurrent identical clears both succeed but only one writes", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  let writes = 0;
  globalThis.__starting = () => { writes++; };
  const results = await Promise.all([
    save([], revision, { clear: true }),
    save([], revision, { clear: true }),
  ]);
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  assert.equal(results[0].revision, results[1].revision);
  assert.equal(writes, 1);
  assert.deepEqual(await saved(), []);
});

test("other-group updates after a clear do not let a never-loaded page restore questions", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  assert.equal((await save([], revision, { clear: true })).status, 200);
  writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), {
    state: "submitted", freeText: [], files: [{ field: "Resume", path: "output/synthetic-cv.pdf" }],
  }));
  const before = readFileSync(report, "utf8");
  assert.equal((await save([WHEN], "")).status, 409);
  assert.equal(readFileSync(report, "utf8"), before);
});

test("damaged or missing clear history cannot make removed questions look uninitialized", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  assert.equal((await save([], revision, { clear: true })).status, 200);
  const cleared = readFileSync(report, "utf8");
  for (const damaged of [
    cleared.replace("1. **Why us?**", "**Why us?**"),
    cleared.replace(/### Version history[\s\S]*$/, ""),
  ]) {
    assert.notEqual(damaged, cleared);
    writeFileSync(report, damaged);
    assert.notEqual((await load()).revision, "");
    assert.equal((await save([WHY], "")).status, 409);
    assert.equal(readFileSync(report, "utf8"), damaged);
  }
});

test("a core without the commit-time section guard cannot clear questions", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  const before = readFileSync(report, "utf8");
  const olderRoot = mkdtempSync(join(dataRoot, "older-core-"));
  writeFileSync(join(olderRoot, "application-answers.mjs"),
    `export { parseApplicationAnswersSection, parseApplicationAnswersHistory, upsertApplicationAnswersSection } from ${JSON.stringify(pathToFileURL(join(codeRoot, "application-answers.mjs")).href)};`);
  globalThis.__starting = () => assert.fail("an unguarded clear must not invoke the writer");
  process.env.CAREER_OPS_CODE_ROOT = olderRoot;
  try {
    const result = await save([], revision, { clear: true });
    assert.equal(result.status, 409);
    assert.match(result.error, /Update application-answers\.mjs/);
    assert.equal(readFileSync(report, "utf8"), before);
  } finally {
    process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  }
});

test("a stale nonempty save cannot restore deliberately cleared answers", async () => {
  cliSaves([WHY]);
  const page = await load();
  const cleared = await save([], page.revision, { clear: true });
  assert.equal(cleared.status, 200);
  assert.notEqual(cleared.revision, "", "a saved empty section is not an absent section");
  const before = readFileSync(report, "utf8");
  const stale = await save([WHY, WHEN], page.revision);
  assert.equal(stale.status, 409);
  assert.equal(stale.code, "answers-changed");
  assert.equal(readFileSync(report, "utf8"), before);
  assert.deepEqual(await saved(), []);
  assert.equal((await save([WHEN], cleared.revision)).status, 200, "a page that loaded the clear may add questions");
});

test("an in-flight draft cannot restore questions cleared while it ran", async () => {
  cliSaves([BLANK]);
  const page = await load();
  let clearedText;
  const result = await draft(page.freeText, page.revision, async () => {
    assert.equal((await save([], page.revision, { clear: true })).status, 200);
    clearedText = readFileSync(report, "utf8");
  });
  assert.equal(result.status, 409);
  assert.equal(result.code, "answers-changed");
  assert.equal(result.questions[0].answer, "Drafted.");
  assert.equal(readFileSync(report, "utf8"), clearedText);
  assert.deepEqual(await saved(), []);
});

test("empty or malformed requests cannot implicitly clear saved questions", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  const before = readFileSync(report, "utf8");
  for (const [questions, extra] of [
    [[], {}],
    [undefined, { clear: true }],
    [null, { clear: true }],
    [{}, { clear: true }],
    [[null], { clear: true }],
    [[{ question: "   " }], { clear: true }],
    [[], { clear: "true" }],
    [[], { clear: false }],
    [[WHY], { clear: true }],
  ]) {
    assert.equal((await save(questions, revision, extra)).status, 400, JSON.stringify({ questions, extra }));
    assert.equal(readFileSync(report, "utf8"), before);
  }
});

test("clearing requires a loaded revision and never starts an empty draft", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  const before = readFileSync(report, "utf8");
  for (const base of [undefined, "", null, 7]) {
    assert.equal((await save([], base, { clear: true })).status, 400);
  }
  globalThis.__planner = () => assert.fail("an empty draft must not run the planner");
  for (const extra of [{ draft: true }, { draft: true, clear: true }, { draft: "true", clear: true }]) {
    assert.equal((await save([], revision, { cliId: "claude", ...extra })).status, 400);
  }
  assert.equal(readFileSync(report, "utf8"), before);
});

test("a stale clear cannot replace another tab's answers or a removed section", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  for (const text of [
    core.upsertApplicationAnswersSection("# Acme\n", { freeText: [WHEN] }),
    "# Acme\n\nEvaluated again.\n",
  ]) {
    writeFileSync(report, text);
    const result = await save([], revision, { clear: true });
    assert.equal(result.status, 409);
    assert.equal(result.code, "answers-changed");
    assert.equal(readFileSync(report, "utf8"), text);
  }
});

test("a clear keeps an unreadable section intact", async () => {
  writeFileSync(report, core.upsertApplicationAnswersSection("# Acme\n", {
    freeText: [WHY], fieldValues: [{ question: "Notice period", answer: "30 days" }],
  }));
  const { revision } = await load();
  const valid = readFileSync(report, "utf8");
  const malformed = valid.replace("1. **Notice period:** 30 days", "1. Notice period: 30 days");
  assert.notEqual(malformed, valid);
  writeFileSync(report, malformed);
  assert.equal((await save([], revision, { clear: true })).status, 409);
  assert.equal(readFileSync(report, "utf8"), malformed);
});

test("a CLI change between checking and clearing is kept", async () => {
  cliSaves([WHY]);
  const { revision } = await load();
  let kept;
  globalThis.__starting = () => {
    globalThis.__starting = undefined;
    writeFileSync(report, core.upsertApplicationAnswersSection(readFileSync(report, "utf8"), {
      state: "submitted", freeText: [WHY], files: [{ field: "Resume", path: "output/new-synthetic-cv.pdf" }],
    }));
    kept = readFileSync(report, "utf8");
  };
  const result = await save([], revision, { clear: true });
  assert.equal(result.status, 409);
  assert.equal(result.code, "answers-changed");
  assert.equal(readFileSync(report, "utf8"), kept);
});

test("a caller that sends no base is not checked, and an unusable one is refused", async () => {
  await save([WHY], undefined);
  assert.equal((await save([WHEN], undefined)).status, 200);
  assert.equal((await save([WHY], 7)).status, 400);
  assert.deepEqual(await saved(), [["When can you start?", "In March."]]);
});
