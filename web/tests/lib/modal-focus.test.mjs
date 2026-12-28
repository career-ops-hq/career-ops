import assert from "node:assert/strict";
import { test } from "node:test";
import { createDialogStack } from "../../src/lib/modal-focus.mjs";

test("only the dialog opened last is on top, and closing it hands over to the one below", () => {
  const stack = createDialogStack();
  const lower = {};
  const upper = {};
  assert.equal(stack.isTop(lower), false);
  stack.add(lower);
  assert.equal(stack.isTop(lower), true);
  const closeUpper = stack.add(upper);
  assert.equal(stack.isTop(lower), false);
  assert.equal(stack.isTop(upper), true);
  closeUpper();
  assert.equal(stack.isTop(upper), false);
  assert.equal(stack.isTop(lower), true);
});

test("closing the dialog below leaves the top one in charge", () => {
  const stack = createDialogStack();
  const lower = {};
  const upper = {};
  const closeLower = stack.add(lower);
  stack.add(upper);
  closeLower();
  closeLower();
  assert.equal(stack.isTop(upper), true);
  assert.equal(stack.isTop(lower), false);
});

test("a listener hears every open and close, and can read whether any dialog is left", () => {
  const stack = createDialogStack();
  const seen = [];
  const stop = stack.subscribe(() => seen.push(stack.isEmpty()));
  assert.equal(stack.isEmpty(), true);
  const closeLower = stack.add({});
  const closeUpper = stack.add({});
  closeUpper();
  closeUpper();
  closeLower();
  assert.deepEqual(seen, [false, false, false, true]);
  stop();
  stack.add({});
  assert.equal(seen.length, 4);
});
