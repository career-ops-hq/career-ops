// stopChildOn (#9444): the deadline and request-abort stop every scanner child
// Explore spawns. Driven with a stub child that records the signals it gets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stopChildOn } from "../../src/lib/core/child-stop.mjs";

const stubChild = () => {
  const kills = [];
  return { kills, kill: (sig) => kills.push(sig) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("an already-aborted request stops the child at once", () => {
  const child = stubChild();
  const abort = new AbortController();
  abort.abort();
  const guard = stopChildOn(child, { timeoutMs: 60_000, signal: abort.signal, graceMs: 60_000 });
  assert.deepEqual(child.kills, ["SIGTERM"]);
  assert.equal(guard.timedOut(), false, "an abort is not a timeout");
  guard.dispose();
});

test("an abort while the child runs sends SIGTERM, then SIGKILL after the grace period", async () => {
  const child = stubChild();
  const abort = new AbortController();
  const guard = stopChildOn(child, { timeoutMs: 60_000, signal: abort.signal, graceMs: 20 });
  assert.deepEqual(child.kills, []);
  abort.abort();
  assert.deepEqual(child.kills, ["SIGTERM"]);
  await wait(60);
  assert.deepEqual(child.kills, ["SIGTERM", "SIGKILL"]);
  guard.dispose();
});

test("an aborted child whose deadline passes during the grace period is not a timeout", async () => {
  const child = stubChild();
  const abort = new AbortController();
  const guard = stopChildOn(child, { timeoutMs: 10, signal: abort.signal, graceMs: 60_000 });
  abort.abort();
  await wait(40);
  assert.deepEqual(child.kills, ["SIGTERM"]);
  assert.equal(guard.timedOut(), false);
  guard.dispose();
});

test("the deadline stops the child and is reported as a timeout", async () => {
  const child = stubChild();
  const guard = stopChildOn(child, { timeoutMs: 10, graceMs: 60_000 });
  await wait(40);
  assert.deepEqual(child.kills, ["SIGTERM"]);
  assert.equal(guard.timedOut(), true);
  guard.dispose();
});

test("a settled child is never signalled again", async () => {
  const child = stubChild();
  const abort = new AbortController();
  const guard = stopChildOn(child, { timeoutMs: 10, signal: abort.signal, graceMs: 10 });
  guard.dispose();
  abort.abort();
  await wait(40);
  assert.deepEqual(child.kills, []);
});
