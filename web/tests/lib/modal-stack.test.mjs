// Two dialogs can be open at once (the Report a bug pill sits above the z-50
// overlay), and every open Modal listens on the document. Only the topmost one
// may answer keydown/focusin; if two handlers pull focus back into their own
// panels, they trade focusin events until the stack overflows (#9716).
import assert from "node:assert/strict";
import { test } from "node:test";

import { openModal, closeModal, isTopModal } from "../../src/lib/modal-focus.mjs";

test("only the topmost open modal handles focus and keys", () => {
  const lower = Symbol("lower");
  const top = Symbol("top");
  assert.equal(isTopModal(lower), false);
  openModal(lower);
  assert.equal(isTopModal(lower), true);
  openModal(top);
  assert.equal(isTopModal(lower), false);
  assert.equal(isTopModal(top), true);
  closeModal(top);
  assert.equal(isTopModal(lower), true);
  assert.equal(isTopModal(top), false);
  closeModal(lower);
  assert.equal(isTopModal(lower), false);
});

test("closing a dialog that is not open leaves the topmost as it is", () => {
  const lower = Symbol("lower");
  const top = Symbol("top");
  const gone = Symbol("gone");
  openModal(lower);
  openModal(top);
  closeModal(gone);
  assert.equal(isTopModal(top), true);
  closeModal(lower);
  assert.equal(isTopModal(top), true);
  closeModal(top);
  assert.equal(isTopModal(top), false);
  assert.equal(isTopModal(lower), false);
});

test("opening the same dialog twice does not stack it twice", () => {
  const only = Symbol("only");
  openModal(only);
  openModal(only);
  closeModal(only);
  assert.equal(isTopModal(only), false);
});
