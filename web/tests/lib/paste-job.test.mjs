// paste-job.mjs: the rules behind Add job → Paste text (#7854), plus source
// checks on the two components that use them.
//
// Run (from web/):  node --test tests/lib/paste-job.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADD_JOB_TABS, pasteCaptureRequest, pasteJobLabels, readPasteResult, tabForKey } from "../../src/lib/paste-job.mjs";
import { MIN_JD_CHARS } from "../../src/lib/jd-source.mjs";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const JD = `Senior Engineer\n\n${"Own the deploy pipeline. ".repeat(12)}`;
const REF = "local:jds/2026-11-20_acme_senior-engineer_0123456789abcdef.md";

test("tabs follow the WAI-ARIA keys: arrows wrap, Home and End jump", () => {
  assert.deepEqual(ADD_JOB_TABS, ["link", "paste"]);
  assert.equal(tabForKey("link", "ArrowRight"), "paste");
  assert.equal(tabForKey("paste", "ArrowRight"), "link");
  assert.equal(tabForKey("link", "ArrowLeft"), "paste");
  assert.equal(tabForKey("paste", "ArrowDown"), "link");
  assert.equal(tabForKey("paste", "Home"), "link");
  assert.equal(tabForKey("link", "End"), "paste");
  assert.equal(tabForKey("link", "Enter"), null);
  assert.equal(tabForKey("link", "a"), null);
  assert.equal(tabForKey(/** @type {any} */ ("upload"), "ArrowRight"), null);
});

test("an empty or short paste is answered at once and never sent", () => {
  assert.deepEqual(pasteCaptureRequest({ text: "", evaluate: false }).reason, "empty");
  const short = pasteCaptureRequest({ text: "Senior Engineer", evaluate: true });
  assert.equal(short.ok, false);
  assert.equal(short.reason, "too-short");
  assert.match(short.error, /Paste the whole posting/);
  assert.equal(pasteCaptureRequest({ text: "x".repeat(MIN_JD_CHARS - 1), evaluate: false }).ok, false);
});

test("Add to pipeline asks for an Inbox row; Evaluate asks only for the archive", () => {
  const add = pasteCaptureRequest({ text: `\r\n${JD}\r\n`, company: "  Acme ", role: " Senior Engineer ", evaluate: false });
  assert.equal(add.ok, true);
  assert.deepEqual(add.body, { source: "pasted", text: JD.trim(), company: "Acme", role: "Senior Engineer", pipeline: true });
  const evaluate = pasteCaptureRequest({ text: JD, evaluate: true });
  assert.equal(evaluate.body.pipeline, false);
  assert.equal(evaluate.body.company, "");
  assert.ok(!("url" in evaluate.body), "a paste never carries a URL");
});

test("a capture answer is accepted only with a strict local:jds reference", () => {
  const ok = readPasteResult({ ok: true, reference: REF, duplicate: false }, { evaluate: false });
  assert.deepEqual(ok, { ok: true, reference: REF, duplicate: false, message: "Added to pipeline — not evaluated, job description saved." });
  const dup = readPasteResult({ ok: true, reference: REF, duplicate: true }, { evaluate: false });
  assert.equal(dup.message, "That job description is already in your pipeline — nothing changed.");
  // The row was there but its saved copy was gone, so the writer saved it again.
  const restored = readPasteResult({ ok: true, reference: REF, duplicate: true, archived: true }, { evaluate: false });
  assert.equal(restored.duplicate, true);
  assert.match(restored.message, /already in your pipeline\. Its saved copy was missing, so it was saved again; no row was added\./);
  assert.match(readPasteResult({ ok: true, reference: REF }, { evaluate: true }).message, /Evaluating/);
  for (const reference of [undefined, "local:jds/../cv.md", "https://example.com/job", "local:jds/a b.md"]) {
    const bad = readPasteResult({ ok: true, reference }, { evaluate: true });
    assert.equal(bad.ok, false, String(reference));
  }
});

test("a failed capture shows the server's message, or a generic one", () => {
  assert.deepEqual(readPasteResult({ ok: false, error: "That is only 12 characters." }, { evaluate: false }), { ok: false, message: "That is only 12 characters." });
  assert.equal(readPasteResult(null, { evaluate: true }).message, "Could not save the job description.");
  assert.equal(readPasteResult("<html>", { evaluate: true }).ok, false);
  assert.equal(readPasteResult({ ok: false, error: "" }, { evaluate: true }).message, "Could not save the job description.");
});

test("worker labels use the optional fields, falling back to the reference", () => {
  assert.deepEqual(pasteJobLabels({ company: "Acme", role: "Engineer", reference: REF }), { title: "Evaluate · Acme", subtitle: "Engineer" });
  assert.deepEqual(pasteJobLabels({ reference: REF }), { title: "Evaluate · pasted job description", subtitle: REF });
});

test("the paste form never starts a worker for Add to pipeline, and evaluates only the returned reference", () => {
  const src = readFileSync(join(WEB, "src", "components", "paste-job-form.tsx"), "utf8");
  assert.match(src, /fetch\("\/api\/pipeline\/capture"/);
  assert.match(src, /if \(evaluate\) \{[\s\S]*?startJob\(\{ \.\.\.labels, kind: "evaluate", input: result\.reference/);
  assert.equal((src.match(/startJob\(/g) || []).length, 1, "one start, inside the evaluate branch");
  assert.match(src, /const locked = busy \|\| reading;/, "saving and reading a file both lock the form");
  assert.match(src, /readOnly=\{locked\}/);
  assert.match(src, /aria-disabled=\{locked \|\| undefined\}/, "the buttons stay focusable while a save or a read runs");
  assert.doesNotMatch(src, /disabled=\{(busy|locked)\}/);
  assert.match(src, /aria-invalid=\{textInvalid \|\| undefined\}/, "only an error about the text marks the box invalid");
  assert.match(src, /aria-invalid/);
  assert.match(src, /aria-describedby=\{`\$\{helpId\}\$\{status\?\.field === "file" \? ` \$\{statusId\}` : ""\}`\}/, "a file refusal describes the Choose file button that has focus");
  assert.match(src, /textRef\.current\?\.focus\(\)/, "a refused paste puts focus back on the text");
});

test("Add job has an accessible Link / Paste text switch and keeps the URL form", () => {
  const src = readFileSync(join(WEB, "src", "components", "quick-evaluate.tsx"), "utf8");
  assert.match(src, /role="tablist"/);
  assert.match(src, /role="tab"/);
  assert.match(src, /aria-selected=\{tab === (?:t|tabKey)\}/);
  assert.match(src, /tabIndex=\{tab === (?:t|tabKey) \? 0 : -1\}/);
  assert.match(src, /role="tabpanel"/);
  assert.match(src, /hidden=\{tab !== "link"\}/);
  assert.match(src, /<PasteJobForm evaluationSections=\{sections\} \/>/);
  assert.match(src, /placeholder=(?:"Paste a job URL to evaluate…"|\{t\("Paste a job URL to evaluate…"\)\})/, "the URL tab is unchanged");
});
