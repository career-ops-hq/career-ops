// Tests for the beta "Report a bug" pill's single-flight gate (#9723).
//
// The bug: the pill ignored nothing while collect() ran (~1 s, no feedback), so
// three quick clicks started three opens. Each one awaited collect() and then
// called setOpen(true), so closing the dialog let the next pending open show it
// again — it reopened by itself after Escape or Cancel.
//
// Run:  node --test tests/lib/open-gate.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenGate } from "../../src/lib/beta/open-gate.mjs";

test("the first click passes and a click while it is still collecting is ignored", () => {
  const gate = createOpenGate();
  assert.equal(gate.tryBegin(), true);
  assert.equal(gate.isOpening(), true);
  assert.equal(gate.tryBegin(), false);
  assert.equal(gate.tryBegin(), false);
});

test("after the open finishes, the next click passes again", () => {
  const gate = createOpenGate();
  assert.equal(gate.tryBegin(), true);
  gate.end();
  assert.equal(gate.isOpening(), false);
  assert.equal(gate.tryBegin(), true);
});

test("a collect() that throws still releases the gate (end() in a finally)", async () => {
  const gate = createOpenGate();
  let opened = 0;
  const openReport = async (collect) => {
    if (!gate.tryBegin()) return;
    try {
      await collect();
      opened += 1;
    } finally {
      gate.end();
    }
  };
  await assert.rejects(openReport(async () => Promise.reject(new Error("collect failed"))));
  assert.equal(opened, 0);
  await openReport(async () => {});
  assert.equal(opened, 1);
});

test("three quick clicks open once, so closing the dialog has nothing left to reopen it", async () => {
  const gate = createOpenGate();
  let opens = 0;
  let release;
  const collecting = new Promise((r) => (release = r));
  const openReport = async () => {
    if (!gate.tryBegin()) return;
    try {
      await collecting;
      opens += 1; // setOpen(true)
    } finally {
      gate.end();
    }
  };
  const clicks = [openReport(), openReport(), openReport()];
  release();
  await Promise.all(clicks);
  assert.equal(opens, 1);
  // The user closed the dialog; a later click still opens it again.
  await openReport();
  assert.equal(opens, 2);
});
