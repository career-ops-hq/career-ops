// The review screen and the fill route are what the person can see: a green
// "pre-filled" banner, a resume claim, and an employer window. These read the
// source the page ships, so a rewrite that puts the old promise back fails here.
//
// Run: node --test tests/lib/apply-handoff-wiring.test.mjs

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { fillIssue } from "../../src/lib/apply/handoff-gate.mjs";

// Fill and drive blank a screening guess the profile does not state. An empty
// root keeps this file off a real profile. CAREER_OPS_PROFILE names a file
// directly and would ignore that root.
process.env.CAREER_OPS_ROOT = mkdtempSync(join(tmpdir(), "apply-handoff-"));
delete process.env.CAREER_OPS_PROFILE;

const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");

test("a finished agent drive drops the previous read-back before merging gaps", () => {
  const provider = readFileSync(join(src, "components/apply/apply-provider.tsx"), "utf8");
  const agent = provider.slice(provider.indexOf("const agentFill"));
  assert.match(agent, /withoutReadbackIssues\(prev\)/);
  assert.match(agent, /issuesAfterAgent\(/);
});

test("the review screen does not promise a CV from the field label alone", () => {
  const view = readFileSync(join(src, "components/apply-view.tsx"), "utf8");
  assert.match(view, /resumeFieldNotice\(/);
  assert.doesNotMatch(view, /will be attached automatically/);
});

test("the fill route holds the employer window when the handoff gate refuses", () => {
  const route = readFileSync(join(src, "app/api/apply/fill/route.ts"), "utf8");
  assert.match(route, /handoffDecision\(/);
  assert.match(route, /decision\.handoff/);
});

test("a finished fill is not marked pre-filled unless the server handed the window over", () => {
  const provider = readFileSync(join(src, "components/apply/apply-provider.tsx"), "utf8");
  assert.match(provider, /if \(d\.handedOff\)/);
});

const sessionStub = `
export function getSession() { return globalThis.__applyFixture.closed ? undefined : globalThis.__applyFixture.session; }
export function earlierCvLeft() { return globalThis.__applyFixture.earlierCv || []; }
// A refusal closes the window, as closeSession() does: the session goes first.
function refusal(hit) {
  if (!hit) return null;
  globalThis.__applyFixture.closed = true;
  globalThis.__applyFixture.session.page.emit?.("close");
  return hit;
}
export async function fillSession(id, answers, fields, cvPath, cvUploadName, readbackAnswers) {
  globalThis.__applyFixture.fillCalls += 1;
  globalThis.__applyFixture.fillAnswers = answers;
  globalThis.__applyFixture.readbackAnswers = readbackAnswers;
  globalThis.__applyFixture.duringFill?.();
  return globalThis.__applyFixture.fillResult;
}
export async function heldFill() { return globalThis.__applyFixture.held || null; }
export async function handoffSession(id) {
  globalThis.__applyFixture.handoffCalls.push(id);
  if (globalThis.__applyFixture.handoffThrow) throw new Error(globalThis.__applyFixture.handoffThrow);
  return globalThis.__applyFixture.handoffResult;
}
export async function finalizeDrivenSession() {
  const fixture = globalThis.__applyFixture;
  if (fixture.frozen) return new Promise(() => {});
  fixture.finalizeCalls = (fixture.finalizeCalls || 0) + 1;
  if (fixture.finalizeRefused) return { unsupported: refusal(fixture.finalizeRefused) };
  if (fixture.finalizeResult === null) return null;
  if (fixture.finalFields) fixture.session.fields = fixture.finalFields;
  return { title: fixture.session.title, fields: fixture.session.fields, issues: fixture.finalizeIssues || [] };
}
export async function extractCurrent() { return { form: {} }; }
export function isApplicationFormFn() { return true; }
export async function refusedDestination() {
  globalThis.__applyFixture.duringRefusedCheck?.();
  return refusal(globalThis.__applyFixture.refused);
}
export async function restoreTags() {}
`;
const cvStub = `
export async function resolveSessionCv({ onAmbiguous }) {
  if (globalThis.__applyFixture.ambiguous) onAmbiguous();
  if (globalThis.__applyFixture.cvThrow) throw new Error(globalThis.__applyFixture.cvThrow);
  return globalThis.__applyFixture.cvPath;
}
export function uploadNameForCv() { return "Fixture-Candidate.pdf"; }
`;
const driveStub = `
export async function driveSession(page, cliId, goal, isFormReady, emit, budget, answers, refused, watch) {
  const fixture = globalThis.__applyFixture;
  fixture.duringDrive?.(watch);
  if (fixture.driveThrow) throw new Error(fixture.driveThrow);
  // The drive asks between its steps whether the page is on a refused site.
  const hit = fixture.driveFindsRefused ? await refused() : null;
  return hit ? { reached: false, turns: 1, reason: "unsupported", steps: [], unsupported: hit } : fixture.driveResult;
}
`;
const diagnoseStub = `
export async function verifyFill(frame, fields, answers) {
  if (globalThis.__applyFixture.frozen) return new Promise(() => {});
  globalThis.__applyFixture.verifyAnswers = answers;
  return globalThis.__applyFixture.verifyIssues;
}
export async function classifyEmpty() { if (globalThis.__applyFixture.frozen) return new Promise(() => {}); return { message: "fixture" }; }
`;
const cliStub = `
export function resolveCliOrFallback() { return { spec: { id: "claude" } }; }
`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({
      "@/lib/apply/session": sessionStub,
      "@/lib/apply/cv": cvStub,
      "@/lib/apply/drive": driveStub,
      "@/lib/apply/diagnose": diagnoseStub,
      "@/lib/clis": cliStub,
    })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const { POST: fillPost } = await import("../../src/app/api/apply/fill/route.ts");
const { POST: drivePost } = await import("../../src/app/api/apply/drive/route.ts");

function resetFixture(over = {}) {
  globalThis.__applyFixture = {
    handoffCalls: [],
    fillCalls: 0,
    cvPath: null,
    cvThrow: "",
    fillResult: { steps: [], issues: [] },
    verifyIssues: [],
    driveResult: { reached: true, turns: 1, reason: "reached", steps: [] },
    session: {
      id: "sess-1",
      title: "Role at Fixture",
      url: "https://jobs.example.test/apply",
      page: { on() {}, off() {}, mainFrame: () => ({ url: () => "https://jobs.example.test/apply" }) },
      frame: {},
      fields: [],
    },
    ...over,
  };
}

async function postFill(body) {
  const response = await fillPost(new Request("http://fixture.invalid/api/apply/fill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: "sess-1", handoff: true, ...body }),
  }));
  assert.equal(response.status, 200);
  return response.json();
}

async function postDrive(body) {
  const response = await drivePost(new Request("http://fixture.invalid/api/apply/drive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: "sess-1", goal: "full", ...body }),
  }));
  assert.equal(response.status, 200);
  const text = await response.text();
  return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

test("the fill route does not hand off a blank required screening answer", async () => {
  resetFixture();
  const body = await postFill({
    answers: { visa: "  " },
    fields: [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }],
  });
  assert.equal(body.handedOff, false);
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);
});

test("the fill route does not hand off when a required résumé is missing", async () => {
  resetFixture();
  const body = await postFill({
    answers: {},
    fields: [{ id: "cv", type: "file", label: "Resume/CV", required: true }],
  });
  assert.equal(body.handedOff, false);
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);
});

test("the fill route blanks an unedited sponsorship guess and hands off one the person edited", async () => {
  resetFixture();
  const guessed = await postFill({
    answers: { visa: "No" },
    fields: [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }],
  });
  assert.equal(guessed.handedOff, false);
  assert.deepEqual(globalThis.__applyFixture.fillAnswers, { visa: "" });
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);

  resetFixture();
  const typed = await postFill({
    answers: { visa: "No" },
    edited: ["visa"],
    fields: [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }],
  });
  assert.equal(typed.handedOff, true);
  assert.deepEqual(globalThis.__applyFixture.fillAnswers, { visa: "No" });
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, ["sess-1"]);
});

for (const code of ["submit-held", "submit-unblockable", "fill-ended"]) {
  test(`neither route opens the employer window after ${code}`, async () => {
    const fields = [{ id: "cv", type: "file", label: "Resume/CV", required: true }];
    const outcome = () => ({ cvPath: "/fixture/cv.pdf", fillResult: { steps: [{ fieldId: "cv", ok: true }], issues: [fillIssue(code)] } });
    resetFixture(outcome());
    assert.equal((await postFill({ answers: {}, fields })).handedOff, false);
    assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);

    resetFixture(outcome());
    globalThis.__applyFixture.session.fields = fields;
    const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
    assert.equal(done.filled, false);
    assert.deepEqual(done.gaps.map((gap) => gap.code), [code]);
    assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);
  });
}

test("a form that starts submitting only at the handoff is reported by both routes", async () => {
  resetFixture({ handoffResult: false });
  const filled = await postFill({ answers: {}, fields: [] });
  assert.equal(filled.handedOff, false);
  assert.deepEqual(filled.issues.map((issue) => issue.code), ["submit-held"]);

  // The AI drive without a CV: nothing else has looked at the page since.
  resetFixture({ handoffResult: false });
  const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
  assert.equal(done.filled, false);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["submit-held"]);
});

test("neither route says that it opened a session that is gone", async () => {
  const handoffThrow = "apply session not found (it may have expired)";
  resetFixture({ handoffThrow });
  const response = await fillPost(new Request("http://fixture.invalid/api/apply/fill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: "sess-1", handoff: true, answers: {}, fields: [] }),
  }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: handoffThrow });

  resetFixture({ handoffThrow });
  assert.deepEqual((await postDrive({ answers: [] })).at(-1), { t: "error", message: handoffThrow });
});

test("an AI drive with nothing to review opens no window, and says what is known about the page", async () => {
  const stuck = { reached: false, turns: 1, reason: "stuck", steps: [] };
  for (const [name, over, moved, codes] of [
    ["the AI is stuck", { driveResult: stuck }, false, []],
    ["the page moved during an earlier fill", { driveResult: stuck }, true, ["page-moved"]],
    ["it can't be read as a form", { finalizeResult: null }, false, ["fill-unverified"]],
    ["the page moved earlier, and is still blocked", { driveResult: { ...stuck, held: true } }, true, ["page-moved", "submit-held"]],
    ["a newer fill has it", { cvPath: "/fixture/cv.pdf", driveResult: { ...stuck, reached: true, takenOver: () => true } }, false, ["fill-ended"]],
  ]) {
    resetFixture(over);
    globalThis.__applyFixture.session.moved = moved;
    const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
    assert.equal(done.filled, false, name);
    assert.deepEqual(done.gaps.map((gap) => gap.code), codes, name);
    assert.deepEqual(globalThis.__applyFixture.handoffCalls, [], name);
    assert.equal(globalThis.__applyFixture.fillCalls, 0, `${name}: no CV is attached`);
  }
});

/** A page that the test can move, as the browser would report it. */
function movingPage() {
  const page = new EventEmitter();
  let url = "https://jobs.example.test/apply";
  const frame = { url: () => url };
  page.mainFrame = () => frame;
  return {
    page,
    move() {
      url = "https://jobs.example.test/thanks";
      page.emit("framenavigated", frame);
    },
  };
}

/** The drive's answer when the page moves by itself at `when`. */
async function driveWhilePageMoves(when, over = {}, body = {}) {
  const { page, move } = movingPage();
  resetFixture({ ...over, [when]: move });
  globalThis.__applyFixture.session.page = page;
  const answer = (await postDrive({ answers: [], ...body })).at(-1);
  assert.deepEqual(page.eventNames(), [], "the drive stopped watching the page");
  return answer;
}

const STUCK = { reached: false, turns: 1, reason: "stuck", steps: [] };

test("a page that moved by itself during an AI drive is shown, though there is no form on it", async () => {
  const held = { reached: false, turns: 1, reason: "agent-done", steps: [], held: true };
  for (const [name, over, codes, opened] of [
    ["the AI is stuck on it", { driveResult: STUCK }, ["page-moved"], 1],
    ["it can't be read as a form", { finalizeResult: null }, ["fill-unverified", "page-moved"], 1],
    ["it starts submitting only then", { finalizeResult: null, handoffResult: false }, ["fill-unverified", "page-moved", "submit-held"], 1],
    ["it is still blocked", { driveResult: held }, ["page-moved", "submit-held"], 0],
    ["it cannot be blocked", { driveResult: { ...STUCK, reason: "unblockable", unblockable: true } }, ["page-moved", "submit-unblockable"], 0],
    ["a newer fill has it", { driveResult: { ...held, held: false, takenOver: () => true } }, ["page-moved", "fill-ended"], 0],
  ]) {
    const done = await driveWhilePageMoves("duringDrive", over);
    assert.equal(done.filled, false, name);
    assert.deepEqual(done.gaps.map((gap) => gap.code), codes, name);
    assert.equal(globalThis.__applyFixture.handoffCalls.length, opened, name);
  }
});

test("a page that moved by itself during an AI drive is shown, whatever answer is still missing", async () => {
  const visa = [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }];
  const done = await driveWhilePageMoves("duringDrive", { finalFields: visa });
  assert.equal(done.filled, false);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["screening-empty", "page-moved"]);
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, ["sess-1"]);
});

test("a page that moves after the AI's last press is not taken for the page that press asked for", async () => {
  // Given a drive whose last action was a press of Next
  const { page, move } = movingPage();
  resetFixture({ cvPath: "/fixture/cv.pdf", duringDrive: (watch) => { watch.pressed = true; }, duringFill: move });
  globalThis.__applyFixture.session.page = page;
  const done = (await postDrive({ answers: [] })).at(-1);
  assert.equal(done.filled, false);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["page-moved"]);
});

test("an AI drive that fails after its page moved by itself still says that it may have been sent", async () => {
  for (const [name, over, failure] of [
    ["the window", { handoffThrow: "the window could not be opened" }, "the window could not be opened"],
    ["the drive itself", { driveThrow: "the planner went away" }, "the planner went away"],
  ]) {
    const failed = await driveWhilePageMoves("duringDrive", over);
    assert.equal(failed.t, "error", name);
    assert.ok(failed.message.includes("may already have been sent") && failed.message.includes(failure), name);
    assert.equal(globalThis.__applyFixture.session.moved, true, `${name}: later fills repeat it`);
  }
  // A failure on a page that stayed put says only what failed.
  resetFixture({ handoffThrow: "the window could not be opened" });
  assert.deepEqual((await postDrive({ answers: [] })).at(-1), { t: "error", message: "the window could not be opened" });
  // Unless an earlier fill saw the page move.
  const { page } = movingPage();
  resetFixture({ driveThrow: "the planner went away" });
  Object.assign(globalThis.__applyFixture.session, { page, moved: true });
  assert.match((await postDrive({ answers: [] })).at(-1).message, /may already have been sent.*the planner went away/);
});

test("a page that closes by itself during an AI drive may have sent the application", async () => {
  // The session is still open: nobody but the page closed it.
  const { page } = movingPage();
  resetFixture({ driveResult: STUCK, duringDrive: () => page.emit("close") });
  globalThis.__applyFixture.session.page = page;
  const done = (await postDrive({ answers: [] })).at(-1);
  assert.equal(done.filled, false);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["page-moved"]);
});

test("a page that moves after the CV fill's last look at it is not said to be filled", async () => {
  const done = await driveWhilePageMoves("duringFill", { cvPath: "/fixture/cv.pdf" });
  assert.equal(done.filled, false);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["page-moved"]);
  assert.equal(globalThis.__applyFixture.session.moved, true, "later fills repeat it");
});

const WORKDAY = { vendor: "workday", label: "Workday", postingUrl: "https://fictional.wd1.myworkdayjobs.com/job/1" };
/** Where an AI fill can find that the page is on a site that is never filled. */
const REFUSALS = [
  ["between two steps of the drive", "duringDrive", { refused: WORKDAY, driveFindsRefused: true }],
  ["when the form is read back", "duringDrive", { finalizeRefused: WORKDAY }],
  ["before the window opens, with no form on the page", "duringDrive", { refused: WORKDAY, finalizeResult: null }],
  ["before the window opens, with the AI stuck", "duringDrive", { refused: WORKDAY, driveResult: STUCK }],
  ["before the window opens, with a form to review", "duringDrive", { refused: WORKDAY }],
  ["before the window opens, after the CV was attached", "duringFill", { refused: WORKDAY, cvPath: "/fixture/cv.pdf" }],
];

test("a page that moved by itself onto a site that is never filled is not opened, and may have been sent", async () => {
  for (const [name, when, over] of REFUSALS) {
    const answer = await driveWhilePageMoves(when, over);
    assert.equal(answer.t, "unsupported", name);
    assert.match(answer.message, /may already have been sent.*Workday/, name);
    assert.deepEqual(globalThis.__applyFixture.handoffCalls, [], name);
  }
});

test("a refusal of a page that did not move by itself says nothing about a sent application", async () => {
  // The refusal closes the window. That is career-ops' own doing, not the page going away.
  for (const [name, , over] of REFUSALS.slice(0, 2)) {
    const answer = await driveWhilePageMoves("never", over);
    assert.equal(answer.t, "unsupported", name);
    assert.doesNotMatch(answer.message, /may already have been sent/, name);
  }
  // Unless an earlier fill saw the page move.
  const { page } = movingPage();
  resetFixture({ refused: WORKDAY, driveFindsRefused: true });
  Object.assign(globalThis.__applyFixture.session, { page, moved: true });
  assert.match((await postDrive({ answers: [] })).at(-1).message, /may already have been sent.*Workday/);
});

test("an AI drive on the way to a form does not watch where the page goes", async () => {
  let watching;
  const answer = await driveWhilePageMoves("never", { duringDrive: (watch) => { watching = watch; } }, { goal: "reach" });
  assert.equal(answer.reached, true);
  assert.equal(watching, undefined);
  // An earlier move is not brought up in its refusal either.
  const { page } = movingPage();
  resetFixture({ refused: WORKDAY, driveFindsRefused: true });
  Object.assign(globalThis.__applyFixture.session, { page, moved: true });
  assert.doesNotMatch((await postDrive({ answers: [], goal: "reach" })).at(-1).message, /may already have been sent/);
});

test("a fill that starts while the site of a moved page is checked keeps the page", async () => {
  // After the CV fill the drive's own run has ended by design: the CV fill's answer counts.
  let taken = false;
  const startsMeanwhile = { takenOver: () => taken };
  for (const [name, when, over, codes] of [
    ["with no form on it", "duringDrive", { finalizeResult: null, driveResult: { reached: true, turns: 1, reason: "agent-done", steps: [], ...startsMeanwhile } }, ["fill-unverified", "page-moved", "fill-ended"]],
    ["with a form to review", "duringDrive", { driveResult: { reached: true, turns: 1, reason: "agent-done", steps: [], ...startsMeanwhile } }, ["page-moved", "fill-ended"]],
    ["after the CV was attached", "duringFill", { cvPath: "/fixture/cv.pdf", fillResult: { steps: [], issues: [], ...startsMeanwhile } }, ["fill-ended", "page-moved"]],
  ]) {
    taken = false;
    const done = await driveWhilePageMoves(when, { ...over, duringRefusedCheck: () => { taken = true; } });
    assert.equal(done.filled, false, name);
    assert.deepEqual(done.gaps.map((gap) => gap.code), codes, name);
    assert.deepEqual(globalThis.__applyFixture.handoffCalls, [], name);
  }
});

test("a page that moved while the AI drive attached the CV is shown, whatever is still missing", async () => {
  resetFixture({ cvPath: "/fixture/cv.pdf", fillResult: { steps: [], movedNow: true, issues: [fillIssue("page-moved")] } });
  globalThis.__applyFixture.session.fields = [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }];
  const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
  assert.equal(done.filled, false);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["screening-empty", "page-moved"]);
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, ["sess-1"]);
});

test("the AI drive passes on what attaching the CV did to the page", async () => {
  for (const [code, filled] of [["submit-stopped", true], ["page-moved", false]]) {
    resetFixture({ cvPath: "/fixture/cv.pdf", fillResult: { steps: [], issues: [fillIssue(code)] } });
    const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
    assert.equal(done.filled, filled, code);
    assert.deepEqual(done.gaps.map((gap) => gap.code), [code]);
    assert.deepEqual(globalThis.__applyFixture.handoffCalls, ["sess-1"], "the human still gets to look");
  }
});

test("an AI drive that stopped on a page that cannot be blocked says so, on the way to a form too", async () => {
  const driveResult = { reached: false, turns: 1, reason: "unblockable", steps: [], unblockable: true };
  resetFixture({ driveResult });
  const filled = (await postDrive({ answers: [] })).find((event) => event.t === "done");
  assert.equal(filled.filled, false);
  assert.deepEqual(filled.gaps.map((gap) => gap.code), ["submit-unblockable"]);

  resetFixture({ driveResult });
  const reaching = (await postDrive({ goal: "reach" })).find((event) => event.t === "error");
  assert.equal(reaching.message, fillIssue("submit-unblockable").message);
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);
});

test("an AI drive whose page is still blocked says so and does not wait for that page", async () => {
  const answer = (body) => Promise.race([
    postDrive(body),
    new Promise((resolve, reject) => { setTimeout(reject, 3000, new Error("the route waits for a page that never answers")); }),
  ]);
  for (const reached of [true, false]) {
    for (const cvPath of [null, "/fixture/cv.pdf"]) {
      resetFixture({ frozen: true, cvPath, driveResult: { reached, turns: 1, reason: "agent-done", steps: [], held: true } });
      const filled = (await answer({ answers: [] })).at(-1);
      assert.equal(filled.t, "done");
      assert.equal(filled.filled, false);
      assert.deepEqual(filled.gaps.map((gap) => gap.code), ["submit-held"]);
      assert.equal(globalThis.__applyFixture.fillCalls, 0);

      const reaching = (await answer({ goal: "reach" })).at(-1);
      assert.equal(reaching.t, "error");
      assert.equal(reaching.message, fillIssue("submit-held").message);
      assert.deepEqual(globalThis.__applyFixture.handoffCalls, []);
    }
  }
});

test("no message about a form that submits itself claims more than is known", () => {
  assert.match(fillIssue("page-moved").message, /may already have been sent/);
  for (const code of ["submit-stopped", "submit-held", "submit-unblockable", "page-moved", "fill-ended"]) {
    assert.doesNotMatch(fillIssue(code).message, /nothing was sent|never submit/i);
  }
  const provider = readFileSync(join(src, "components/apply/apply-provider.tsx"), "utf8");
  assert.doesNotMatch(provider, /page changed during fill/);
});

test("the AI is not sent after a fill onto a page that moved on", () => {
  const provider = readFileSync(join(src, "components/apply/apply-provider.tsx"), "utf8");
  assert.match(provider, /!d\.navigated && \([^\n]*\n\s*await agentFillRef\.current\(\)/);
});

test("a page that moved on is shown even when a required answer is missing", async () => {
  const fields = [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }];
  const fill = async (movedNow) => {
    resetFixture({ fillResult: { steps: [], navigated: true, movedNow, issues: [fillIssue("page-moved")] } });
    return await postFill({ answers: {}, fields });
  };
  const filled = await fill(true);
  assert.equal(filled.handedOff, true);
  assert.deepEqual(filled.issues.map((issue) => issue.code), ["page-moved", "screening-empty"], "and what is missing is still said");

  // A later fill of the page it landed on is held to that page's own answers.
  const later = await fill(false);
  assert.equal(later.handedOff, false);
  assert.deepEqual(later.issues.map((issue) => issue.code), ["page-moved", "screening-empty"]);
});

test("a résumé resolve failure still blocks a required résumé and reports the error", async () => {
  resetFixture({ cvThrow: "reports directory is unreadable" });
  globalThis.__applyFixture.session.fields = [{ id: "cv", type: "file", label: "Resume/CV", required: true }];
  const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
  assert.equal(done.filled, false);
  assert.ok(done.gaps.some((gap) => gap.message === "reports directory is unreadable"));
  assert.equal(globalThis.__applyFixture.handoffCalls.length, 0);
  assert.equal(globalThis.__applyFixture.fillCalls, 0);
});

test("a résumé resolve failure still hands off an optional résumé with no other gap", async () => {
  resetFixture({ cvThrow: "reports directory is unreadable" });
  globalThis.__applyFixture.session.fields = [{ id: "cv", type: "file", label: "Resume/CV", required: false }];
  const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
  assert.equal(done.filled, true);
  assert.ok(done.gaps.some((gap) => gap.message === "reports directory is unreadable"));
  assert.deepEqual(globalThis.__applyFixture.handoffCalls, ["sess-1"]);
});

test("a résumé resolve failure does not skip a blank required screening answer", async () => {
  resetFixture({ cvThrow: "reports directory is unreadable" });
  globalThis.__applyFixture.session.fields = [{ id: "visa", type: "text", label: "Will you require visa sponsorship?", required: true }];
  const done = (await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "" }],
  })).find((event) => event.t === "done");
  assert.equal(done.filled, false);
  assert.ok(done.gaps.some((gap) => /sponsorship question is still empty/.test(gap.message)));
  assert.ok(done.gaps.some((gap) => gap.message === "reports directory is unreadable"));
  assert.equal(globalThis.__applyFixture.handoffCalls.length, 0);
});

test("a resolved résumé that did not attach still blocks the handoff", async () => {
  resetFixture({
    cvPath: "/tmp/fixture-cv.pdf",
    fillResult: { steps: [{ fieldId: "cv", ok: false }], issues: [] },
  });
  globalThis.__applyFixture.session.fields = [{ id: "cv", type: "file", label: "Resume/CV", required: false }];
  const done = (await postDrive({ answers: [] })).find((event) => event.t === "done");
  assert.equal(done.filled, false);
  assert.equal(globalThis.__applyFixture.handoffCalls.length, 0);
  assert.equal(globalThis.__applyFixture.fillCalls, 1);
});

test("drive read-back compares the agent's answers and does not type them again", async () => {
  resetFixture({ cvPath: "/tmp/fixture-cv.pdf" });
  globalThis.__applyFixture.session.fields = [
    { id: "visa", type: "radio", label: "Will you require visa sponsorship?", required: true },
  ];
  await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "No" }],
    editedLabels: ["Will you require visa sponsorship?"],
  });
  assert.equal(globalThis.__applyFixture.fillCalls, 1);
  assert.deepEqual(globalThis.__applyFixture.fillAnswers, {});
  assert.deepEqual(globalThis.__applyFixture.readbackAnswers, { visa: "No" });
});

const earlierCv = [{ level: "warn", code: "cv-may-remain", message: "an earlier CV may remain" }];

// Taking a CV off is a change to the form, so it runs as a fill, with the page's
// own submission blocked, also when there is no CV to attach.
test("drive has a fill take off the CV of an earlier try, and tells what became of it", async (t) => {
  for (const code of ["cv-removed", "cv-may-remain"]) {
    await t.test(code, async () => {
      resetFixture({ cvPath: null, earlierCv, fillResult: { steps: [], issues: [{ level: "warn", code, message: code }] } });
      const done = (await postDrive({ answers: [] })).at(-1);
      assert.equal(done.t, "done");
      assert.equal(globalThis.__applyFixture.fillCalls, 1);
      assert.deepEqual(globalThis.__applyFixture.fillAnswers, {});
      assert.deepEqual(done.gaps.map((gap) => gap.code), [code]);
    });
  }
});

test("drive says that an earlier CV may remain when it cannot read the form back", async () => {
  resetFixture({ cvPath: null, finalizeResult: null, earlierCv });
  const done = (await postDrive({ answers: [] })).at(-1);
  assert.equal(globalThis.__applyFixture.fillCalls, 0);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["cv-may-remain", "fill-unverified"]);
});

test("drive says nothing of an earlier CV when it has one to attach but cannot read the form back", async () => {
  resetFixture({ cvPath: "/tmp/fixture-cv.pdf", finalizeResult: null, earlierCv });
  const done = (await postDrive({ answers: [] })).at(-1);
  assert.deepEqual(done.gaps.map((gap) => gap.code), ["fill-unverified"]);
});

// The page drops the CV warnings it showed when a new try answers, so a try that
// stops before the clean-up has to give them itself.
test("the fill route warns about the CV on a page that an earlier fill left blocked", async () => {
  const held = { steps: [], issues: [fillIssue("submit-held")] };
  for (const [over, codes] of [
    [{ earlierCv }, ["submit-held", "cv-may-remain"]],
    [{ earlierCv, ambiguous: true }, ["submit-held", "cv-may-remain", "cv-ambiguous"]],
    [{ ambiguous: true }, ["submit-held", "cv-ambiguous"]],
    [{ earlierCv, cvPath: "/fixture/cv.pdf" }, ["submit-held"]],
  ]) {
    resetFixture({ held, ...over });
    const body = await postFill({ answers: {}, fields: [] });
    assert.deepEqual(body.issues.map((issue) => issue.code), codes);
    assert.equal(body.handedOff, false);
    assert.equal(globalThis.__applyFixture.fillCalls, 0);
  }
});

test("a drive that stopped before the form warns about an earlier CV, unless it has one to attach or lost the page", async () => {
  const stuck = { reached: false, turns: 1, reason: "stuck", steps: [] };
  for (const [name, driveResult, cvPath, codes] of [
    ["stuck", stuck, null, ["cv-may-remain"]],
    ["still blocked", { ...stuck, held: true }, null, ["cv-may-remain", "submit-held"]],
    ["stuck, with a CV to attach", stuck, "/fixture/cv.pdf", []],
    ["another fill has the page", { ...stuck, takenOver: () => true }, null, ["fill-ended"]],
  ]) {
    resetFixture({ driveResult, cvPath, earlierCv });
    const done = (await postDrive({ answers: [] })).at(-1);
    assert.equal(done.filled, false, name);
    assert.deepEqual(done.gaps.map((gap) => gap.code), codes, name);
    assert.equal(globalThis.__applyFixture.fillCalls, 0, name);
  }
});

// A gap replaces the CV warnings the page shows, so it brings the reason for no CV
// along. Without one the page keeps them, next to "couldn't finish".
test("a drive that stopped before the form says why no CV was chosen, when it reports anything", async () => {
  const stuck = { reached: false, turns: 1, reason: "stuck", steps: [] };
  for (const [name, driveResult, over, codes] of [
    ["an earlier CV is left", stuck, { earlierCv }, ["cv-ambiguous", "cv-may-remain"]],
    ["still blocked", { ...stuck, held: true }, {}, ["cv-ambiguous", "submit-held"]],
    ["nothing else to say", stuck, {}, []],
    ["another fill has the page", { ...stuck, takenOver: () => true }, { earlierCv }, ["fill-ended"]],
  ]) {
    resetFixture({ driveResult, cvPath: null, ambiguous: true, ...over });
    const done = (await postDrive({ answers: [] })).at(-1);
    assert.equal(done.filled, false, name);
    assert.deepEqual(done.gaps.map((gap) => gap.code), codes, name);
  }
});

test("drive read-back uses the agent's answers when no résumé is attached", async () => {
  resetFixture();
  globalThis.__applyFixture.session.fields = [
    { id: "visa", type: "radio", label: "Will you require visa sponsorship?", required: true },
  ];
  await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "No" }],
    editedLabels: ["Will you require visa sponsorship?"],
  });
  assert.equal(globalThis.__applyFixture.fillCalls, 0);
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, { visa: "No" });
});

test("drive uses the field type, refuses a bad answers body, and reports a broken profile", async () => {
  resetFixture();
  const badAnswers = await drivePost(new Request("http://fixture.invalid/api/apply/drive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: "sess-1", answers: { a: 1 } }),
  }));
  assert.equal(badAnswers.status, 400);

  const root = process.env.CAREER_OPS_ROOT;
  const config = join(root, "config");
  mkdirSync(config, { recursive: true });
  const file = join(config, "profile.yml");
  try {
    writeFileSync(file, "compensation:\n  target_range: \"$150K-200K\"\n");
    globalThis.__applyFixture.session.fields = [
      { id: "pay", type: "number", label: "Desired salary", required: false },
    ];
    await postDrive({
      answers: [{ id: "pay", label: "Desired salary", value: "$150K-200K" }],
    });
    assert.deepEqual(globalThis.__applyFixture.verifyAnswers, { pay: "150000" });

    writeFileSync(file, "compensation: [\n  - broken\n");
    const broken = await drivePost(new Request("http://fixture.invalid/api/apply/drive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess-1",
        answers: [{ id: "pay", label: "Desired salary", value: "1" }],
      }),
    }));
    assert.equal(broken.status, 500);
    const body = await broken.json();
    assert.match(body.error, /profile\.yml/);
  } finally {
    unlinkSync(file);
  }
});

test("drive read-back drops an unedited sponsorship guess", async () => {
  resetFixture();
  globalThis.__applyFixture.session.fields = [
    { id: "visa", type: "radio", label: "Will you require visa sponsorship?", required: true },
  ];
  const done = (await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "No" }],
  })).find((event) => event.t === "done");
  assert.equal(globalThis.__applyFixture.fillCalls, 0);
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, {});
  assert.equal(done.filled, false);
});

test("a wrong radio on the drive path stays in the done gaps", async () => {
  resetFixture();
  globalThis.__applyFixture.session.fields = [
    { id: "visa", type: "radio", label: "Will you require visa sponsorship?", required: true },
  ];
  globalThis.__applyFixture.verifyIssues = [
    { level: "warn", code: "fill-mismatch", message: "These answers didn't seem to land on the real form — check them: Will you require visa sponsorship?." },
  ];
  const done = (await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "Yes" }],
    editedLabels: ["Will you require visa sponsorship?"],
  })).find((event) => event.t === "done");
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, { visa: "Yes" });
  assert.ok(done.gaps.some((gap) => gap.code === "fill-mismatch"));
});

test("drive read-back uses the fields on the page the agent reached", async () => {
  resetFixture({
    finalFields: [{ id: "office", type: "select", label: "Office", required: true }],
  });
  globalThis.__applyFixture.session.fields = [];
  const done = (await postDrive({
    answers: [{ id: "office", label: "Office", value: "Springfield" }],
  })).find((event) => event.t === "done");
  assert.equal(globalThis.__applyFixture.finalizeCalls, 1);
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, { office: "Springfield" });
  assert.equal(done.filled, true);
});

test("a drive that cannot re-read the form does not check the old fields", async () => {
  resetFixture({ finalizeResult: null });
  globalThis.__applyFixture.session.fields = [
    { id: "visa", type: "radio", label: "Will you require visa sponsorship?", required: true },
  ];
  const done = (await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "No" }],
  })).find((event) => event.t === "done");
  assert.equal(done.filled, false);
  assert.ok(done.gaps.some((gap) => gap.code === "fill-unverified"));
  assert.equal(globalThis.__applyFixture.fillCalls, 0);
  assert.equal(globalThis.__applyFixture.verifyAnswers, undefined);
});

test("drive read-back does not reuse a positional id after the form changes", async () => {
  resetFixture({
    finalFields: [
      { id: "co0", type: "text", label: "Department", nativeId: "dept" },
      { id: "co1", type: "text", label: "Name", nativeId: "name" },
      { id: "co2", type: "select", label: "Office", nativeId: "office", required: true },
    ],
  });
  globalThis.__applyFixture.session.fields = [
    { id: "co0", type: "text", label: "Name", nativeId: "name" },
    { id: "co1", type: "select", label: "Office", nativeId: "office", required: true },
  ];
  const done = (await postDrive({
    answers: [
      { id: "co0", label: "Name", value: "Ada" },
      { id: "co1", label: "Office", value: "Springfield" },
    ],
  })).find((event) => event.t === "done");
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, { co1: "Ada", co2: "Springfield" });
  assert.equal(done.filled, true);
});

test("a dropped answer is unverified on the drive result", async () => {
  resetFixture({
    finalFields: [
      { id: "co0", type: "text", label: "Team" },
      { id: "co1", type: "text", label: "Phone" },
      { id: "co2", type: "text", label: "Phone" },
    ],
  });
  globalThis.__applyFixture.session.fields = [
    { id: "co0", type: "text", label: "Phone" },
    { id: "co1", type: "text", label: "Phone" },
  ];
  const done = (await postDrive({
    answers: [
      { id: "co0", label: "Phone", value: "111" },
      { id: "co1", label: "Phone", value: "222" },
    ],
  })).find((event) => event.t === "done");
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, {});
  assert.equal(done.filled, true);
  assert.ok(done.gaps.some((gap) => gap.code === "fill-unverified" && gap.message.includes("Phone")));
});

test("drive read-back follows a swapped control by its DOM id", async () => {
  resetFixture({
    finalFields: [
      { id: "co0", type: "tel", label: "Phone", nativeId: "mobile" },
      { id: "co1", type: "tel", label: "Phone", nativeId: "home" },
    ],
  });
  globalThis.__applyFixture.session.fields = [
    { id: "co0", type: "tel", label: "Phone", nativeId: "home" },
    { id: "co1", type: "tel", label: "Phone", nativeId: "mobile" },
  ];
  await postDrive({
    answers: [
      { id: "co0", label: "Phone", value: "111" },
      { id: "co1", label: "Phone", value: "222" },
    ],
  });
  assert.deepEqual(globalThis.__applyFixture.verifyAnswers, { co0: "222", co1: "111" });
});

test("every dropped answer is named on the drive result", async () => {
  const names = ["City", "State", "Country", "Postal", "Street"];
  resetFixture({ finalFields: [{ id: "co0", type: "text", label: "Team" }] });
  globalThis.__applyFixture.session.fields = [];
  const done = (await postDrive({
    answers: names.map((label, index) => ({ id: `old${index}`, label, value: "x" })),
  })).find((event) => event.t === "done");
  const gap = done.gaps.find((item) => item.code === "fill-unverified");
  assert.ok(gap);
  for (const name of names) assert.match(gap.message, new RegExp(name));
  assert.equal(gap.message.includes("…"), false);
});

test("a full drive keeps the fencing warning from finalization", async () => {
  resetFixture({
    finalizeIssues: [{ level: "warn", code: "cli-unfenced", message: "This CLI read the form without verified fencing." }],
  });
  globalThis.__applyFixture.session.fields = [
    { id: "visa", type: "radio", label: "Will you require visa sponsorship?", required: true },
  ];
  const done = (await postDrive({
    answers: [{ id: "visa", label: "Will you require visa sponsorship?", value: "No" }],
    editedLabels: ["Will you require visa sponsorship?"],
  })).find((event) => event.t === "done");
  assert.ok(done.gaps.some((gap) => gap.code === "cli-unfenced"));
  assert.equal(done.filled, true);
});
