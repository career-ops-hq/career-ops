// Parity test for the web's copy of the core score-action table.
//
// web/src/lib/core/score-action.mjs mirrors lib/score-action.mjs the way the
// other core mirrors do: the web bundle cannot import the repo-root core
// (web/next.config.mjs pins the Turbopack root to web/). The two banner
// comments differ on purpose, so the copies are compared by behaviour over a
// table of inputs — the rule ascii-fold, normalize-text-key and url-key already
// follow — and not byte for byte. A threshold that moves in one copy and not
// the other is exactly what this catches.
//
// Run:  node --test tests/lib/score-action-parity.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const core = await import(pathToFileURL(path.join(ROOT, "lib", "score-action.mjs")).href);
const web = await import(pathToFileURL(path.join(ROOT, "web", "src", "lib", "core", "score-action.mjs")).href);

// Band floors, the triage pass line, the PDF gate, and inputs no scorer should
// ever hand over: both copies must answer the same thing for all of them.
const SCORES = [-1, 0, 2.9, 3, 3.4, 3.5, 3.99, 4, 4.49, 4.5, 5, 5.1, 0.0001, Number.NaN, "4", null, undefined];
const THRESHOLDS = [0, 3, 3.5, 4, 4.5, 5, 6];

const show = (value) => (typeof value === "number" && Number.isNaN(value) ? "NaN" : JSON.stringify(value));

test("the web copy answers bandForScore exactly like the core", () => {
  for (const score of SCORES) {
    assert.deepEqual(
      web.bandForScore(score),
      core.bandForScore(score),
      `bandForScore(${show(score)}) differs between the copies`,
    );
  }
});

test("the web copy answers recommendationFor exactly like the core", () => {
  for (const score of SCORES) {
    for (const flags of [{}, { hardStop: true }, { suspicious: true }, { hardStop: true, suspicious: true }]) {
      assert.deepEqual(
        web.recommendationFor(score, flags),
        core.recommendationFor(score, flags),
        `recommendationFor(${show(score)}, ${JSON.stringify(flags)}) differs between the copies`,
      );
    }
  }
});

test("the web copy answers triageVerdict and pdfGateAllows exactly like the core", () => {
  for (const score of SCORES) {
    assert.deepEqual(web.triageVerdict(score), core.triageVerdict(score), `triageVerdict(${show(score)}) differs`);
    assert.deepEqual(web.pdfGateAllows(score), core.pdfGateAllows(score), `pdfGateAllows(${show(score)}) differs`);
    for (const threshold of THRESHOLDS) {
      assert.deepEqual(
        web.triageVerdict(score, threshold),
        core.triageVerdict(score, threshold),
        `triageVerdict(${show(score)}, ${threshold}) differs between the copies`,
      );
      assert.deepEqual(
        web.pdfGateAllows(score, threshold),
        core.pdfGateAllows(score, threshold),
        `pdfGateAllows(${show(score)}, ${threshold}) differs between the copies`,
      );
    }
  }
});

test("the web copy carries the same constants and bands as the core", () => {
  for (const name of ["SCORE_MIN", "SCORE_MAX", "APPLY_MIN", "STRONG_APPLY_MIN", "MAYBE_MIN", "TRIAGE_PASS_MIN", "PDF_GATE_DEFAULT"]) {
    assert.equal(web[name], core[name], `${name} differs between the copies`);
  }
  assert.deepEqual(web.SCORE_BANDS, core.SCORE_BANDS, "SCORE_BANDS differs between the copies");
});