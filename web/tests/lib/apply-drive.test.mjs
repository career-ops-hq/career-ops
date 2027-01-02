// Tests for the drive loop's action executor: what is actually done to the page
// when the planner picks an action, and what is refused.
//
// submit-guard.test.mjs pins the rule ("would clicking this submit the
// application?"). This pins where the rule is applied. "Nothing is ever
// submitted automatically" is enforced at runtime in executeAction
// (src/lib/apply/drive-action.mjs), and every way of losing it leaves the rule
// itself intact: an action branch that skips the check, a selector resolved
// again after it, a fallback that acts on an element the main path refused, a
// decision taken on the snapshot instead of on the element as it is now.
//
// The executor runs here against a fake Playwright page whose form has a real
// submit control: clicking it counts a submission, and `fill()` rejects on it the
// way Playwright's does on a button. The planner is a script of actions in place
// of the LLM. Element facts are read by the real `factsOf`, off fake elements
// that answer the DOM calls it makes, so skipping the re-read is observable too.
//
// driveSession itself (drive.ts) is TypeScript behind the `@/` alias and spawns
// the CLI, so it cannot be imported here. The last tests read its source
// instead, in the style of drive-stream-close.test.mjs: the loop must hand every
// action to this executor and do nothing to an element on its own.
//
// Run (from web/):  node --test tests/lib/apply-drive.test.mjs

import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { endDrive, executeAction, factsOf, handOver, listedFieldLabel, releaseSubmitBlock, snapshotChoiceLine, takeDrive, takeLateStops, watchFrame } from "../../src/lib/apply/drive-action.mjs";
import { isSubmitControl, snapshotLabel } from "../../src/lib/apply/submit-guard.mjs";

// ── The fake page ──

const FILLABLE = new Set(["", "text", "email", "tel", "url", "search", "number", "password"]);

/** As much of a window as `armSubmitBlock` uses: capture listeners, and the two
 *  methods that submit a form from script. */
class FakeWindow {
  constructor() {
    this.listeners = [];
    class Document { open() {} write() {} writeln() {} }
    this.document = new (class HTMLDocument extends Document {})();
    this.HTMLFormElement = class {
      submit() { this.submits++; }
      requestSubmit() { this.submits++; }
    };
  }
  addEventListener(type, fn) {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type, fn) {
    this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn);
  }
  /** True when no listener refused the event. */
  dispatch(type, el) {
    let refused = false;
    const event = { composedPath: () => [el], preventDefault: () => { refused = true; }, stopImmediatePropagation: () => { refused = true; } };
    for (const l of this.listeners.filter((x) => x.type === type)) if (!refused) l.fn(event);
    return !refused;
  }
}

/** As much of a DOM element as `factsOf` and `armSubmitBlock` read. */
class FakeElement {
  constructor(id, { tag, attrs = {}, text = "", value = "", form = null, options = [], submits = false, clickFails = false }) {
    Object.assign(this, { id, tag, attrs: { ...attrs }, textContent: text, value, form, options, submits, clickFails });
    this.attached = true;
  }
  get tagName() {
    return this.tag.toUpperCase();
  }
  get type() {
    const type = this.attrs.type ?? "";
    return this.tag === "button" && !["submit", "reset", "button"].includes(type) ? "submit" : type;
  }
  get placeholder() {
    return this.attrs.placeholder ?? "";
  }
  get name() {
    return this.attrs.name ?? "";
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  closest(selector) {
    return selector === "form" ? this.form : null;
  }
  matches() {
    return this.tag === "button" || this.tag === "a" || this.attrs.role === "button";
  }
}

/** A Playwright ElementHandle bound to one element, for good: what it was
 *  resolved to is what every later call acts on. */
class FakeHandle {
  constructor(page, el) {
    Object.assign(this, { page, el, disposed: false });
  }
  async evaluate(fn, arg) {
    if (!this.el.attached) throw new Error("Element is not attached to the DOM");
    const facts = fn(this.el, arg);
    // The page is free to change the moment the read returns.
    if (fn === factsOf) this.page.afterRead?.();
    return facts;
  }
  async scrollIntoViewIfNeeded() {}
  async click() {
    if (this.el.clickFails) throw new Error("Timeout 6000ms exceeded while waiting for the element to be visible and enabled");
    this.page.log.push(`click:${this.el.id}`);
    if (!this.page.window.dispatch("click", this.el)) return;
    this.el.onClick?.(this.el);
    if (this.el.submits && this.page.window.dispatch("submit", this.el.form)) this.el.form.submits++;
    // A checkbox click toggles. The listed-choice path must not use this.
    if (String(this.el.attrs.type || "").toLowerCase() === "checkbox") this.el.checked = !this.el.checked;
  }
  async check() {
    if (this.el.clickFails) throw new Error("Timeout 6000ms exceeded while waiting for the element to be visible and enabled");
    const type = String(this.el.attrs.type || "").toLowerCase();
    if (type !== "checkbox" && type !== "radio") throw new Error("Not a checkbox or radio button");
    this.el.checked = true;
    this.page.log.push(`check:${this.el.id}`);
  }
  async fill(text) {
    const { tag, attrs } = this.el;
    const fillable = tag === "textarea" || (tag === "input" && FILLABLE.has(attrs.type ?? ""));
    if (!fillable) throw new Error("Element is not an <input>, <textarea> or [contenteditable] element");
    this.el.value = text;
    this.page.log.push(`fill:${this.el.id}=${text}`);
  }
  async selectOption(wanted) {
    if (this.el.tag !== "select") throw new Error("Element is not a <select> element");
    const by = typeof wanted === "string" ? "value" : "label";
    const want = typeof wanted === "string" ? wanted : wanted.label;
    const option = this.el.options.find((o) => o[by] === want);
    if (!option) throw new Error("did not find some options");
    this.el.value = option.value;
    this.page.log.push(`select:${this.el.id}=${option.value} (by ${by})`);
  }
  async dispose() {
    this.disposed = true;
  }
}

/** The Page and its main Frame in one object: `log` is everything that was done
 *  to the page, `selectors` every selector that was resolved against it. */
class FakePage {
  constructor() {
    this.window = new FakeWindow();
    this.form = Object.assign(new this.window.HTMLFormElement(), { submits: 0 });
    this.elements = [];
    this.log = [];
    this.selectors = [];
    this.handles = [];
    // keyboard.type presses a key per character, so a line break is an Enter on the focused
    // control: implicit submission. insertText dispatches no key events.
    this.keyboard = {
      type: async (text) => { this.log.push(`keyboard-type:${text}`); if (/[\r\n]/.test(text)) this.form.submits++; },
      insertText: async (text) => void this.log.push(`keyboard:${text}`),
    };
  }
  /** Add a control inside the form (pass `form: null` for one outside it) and
   *  tag it the way a snapshot would. */
  add(id, spec) {
    const el = new FakeElement(id, { form: this.form, ...spec });
    el.ownerDocument = { defaultView: this.window };
    el.attrs["data-co-ref"] = `etest-${this.elements.length}`;
    this.elements.push(el);
    return el;
  }
  el(id) {
    return this.elements.find((e) => e.id === id);
  }
  ref(id) {
    return this.el(id).attrs["data-co-ref"];
  }
  /** The refs a snapshot would offer: every control the guard does not refuse. */
  snapshot() {
    return new Set(this.elements.filter((e) => !isSubmitControl(factsOf(e, null))).map((e) => e.attrs["data-co-ref"]));
  }
  /** Every ref on the page, the submit control's included: a snapshot that
   *  failed to hold one back. */
  everyRef() {
    return new Set(this.elements.map((e) => e.attrs["data-co-ref"]));
  }
  async $(selector) {
    this.selectors.push(selector);
    const ref = /^\[data-co-ref="(.*)"\]$/.exec(selector)?.[1];
    const el = this.elements.find((e) => e.attached && e.attrs["data-co-ref"] === ref);
    if (!el) return null;
    const handle = new FakeHandle(this, el);
    this.handles.push(handle);
    return handle;
  }
  async waitForLoadState() {}
  async evaluate() {
    this.log.push("scroll");
  }
}

const SUBMIT = { tag: "button", attrs: { type: "submit" }, text: "Submit application", submits: true };

/** A one-page application: three fields, a pager, and the button that files it. */
function applicationForm(submit = SUBMIT) {
  const page = new FakePage();
  page.add("name", { tag: "input", attrs: { type: "text", name: "name", "aria-label": "Full name" } });
  page.add("country", { tag: "select", attrs: { name: "country", "aria-label": "Country" }, options: [{ label: "Germany", value: "DE" }, { label: "France", value: "FR" }] });
  // A scripted widget: Playwright's fill() rejects on it, which is the way into
  // the type branch's click-then-keyboard fallback.
  page.add("pronouns", { tag: "div", attrs: { role: "combobox", "aria-label": "Pronouns" } });
  page.add("next", { tag: "button", attrs: { type: "button" }, text: "Next step" });
  page.add("submit", submit);
  return page;
}

/** One turn: the page is its own main frame here. */
const act = (page, action, actionable = page.snapshot()) => executeAction(page, page, action, actionable);

/** Nothing was done to the page, and whatever was resolved was released. */
function assertUntouched(page) {
  assert.deepEqual(page.log, [], "nothing may be done to the page");
  assert.equal(page.form.submits, 0, "the form must not be submitted");
  assert.ok(page.handles.every((h) => h.disposed), "every resolved handle is released");
}

// The three verbs that name a ref, each with the payload the planner would send.
const REF_ACTIONS = [
  { action: "click" },
  { action: "type", text: "Jane Doe" },
  { action: "select", value: "DE" },
];

// The shapes a final button takes. Each one is refused by a different reading in
// submit-guard.mjs, and none of them takes fill() or selectOption().
const SUBMIT_SHAPES = [
  ["<button type=submit>", SUBMIT],
  ["<input type=submit>", { tag: "input", attrs: { type: "submit" }, value: "Submit", submits: true }],
  ["a typeless <button> inside the form", { tag: "button", text: "Weiter", submits: true }],
  ["a scripted type=button reading «Bewerbung absenden»", { tag: "button", attrs: { type: "button" }, text: "Bewerbung absenden", submits: true }],
  ['<div role="button">Send</div>', { tag: "div", attrs: { role: "button" }, text: "Send", submits: true }],
  ["an icon-only button named by aria-label", { tag: "button", attrs: { type: "button", "aria-label": "Submit application" }, submits: true }],
];

// ── The fixture is not inert ──

test("fixture: the fake submit control submits when clicked, and rejects fill() and selectOption()", async () => {
  // Given the form's submit control, reached without the executor
  const page = applicationForm();
  const handle = await page.$(`[data-co-ref="${page.ref("submit")}"]`);

  // When it is acted on directly
  // Then fill() and selectOption() reject, which is what sends an unguarded
  // `type` into its click fallback, and a click files the form. Every refusal
  // below is measured against this: the page can be submitted, and was not.
  await assert.rejects(handle.fill("x"));
  await assert.rejects(handle.selectOption({ label: "x" }));
  await handle.click();
  assert.equal(page.form.submits, 1);
});

// ── The guard, per action branch ──

for (const [shape, submit] of SUBMIT_SHAPES) {
  for (const action of REF_ACTIONS) {
    test(`${action.action} aimed at ${shape} is refused as a submit control`, async () => {
      // Given a snapshot that offered the submit control's ref, so nothing but
      // the check at action time stands between the planner and the button
      const page = applicationForm(submit);

      // When the planner aims this action at it
      const outcome = await act(page, { ...action, ref: page.ref("submit") }, page.everyRef());

      // Then it is refused by name, and neither the action nor the fallback
      // inside its branch reached the element
      assert.equal(outcome.refusal, "submit-control");
      assert.equal(outcome.note, "refused to click a submit control (the human submits)");
      assert.match(outcome.detail, /^blocked submit "/);
      assertUntouched(page);
    });
  }
}

test("any action that names a ref is cleared, not only the three that use one", async () => {
  // Given actions whose branch never touches an element: scroll, and a verb
  // the executor does not know
  for (const action of ["scroll", "press", "submit"]) {
    const page = applicationForm();

    // When they name the submit control anyway
    const outcome = await act(page, { action, ref: page.ref("submit") }, page.everyRef());

    // Then the ref is what gets them refused, before the verb is looked at
    assert.equal(outcome.refusal, "submit-control", action);
    assertUntouched(page);
  }
});

// ── The re-read at action time ──

const TURNS_INTO_SUBMIT = [
  ["is relabelled «Submit application» on the last step", (el) => { el.textContent = "Submit application"; }],
  ["loses its type attribute", (el) => { delete el.attrs.type; }],
  ["gets an aria-label naming the submit action", (el) => { el.attrs["aria-label"] = "Bewerbung absenden"; }],
];

for (const [how, mutate] of TURNS_INTO_SUBMIT) {
  for (const action of REF_ACTIONS) {
    test(`${action.action} is refused when the control ${how} after the snapshot`, async () => {
      // Given a pager the snapshot rightly offered
      const page = applicationForm();
      const offered = page.snapshot();
      assert.ok(offered.has(page.ref("next")), "the snapshot offers the pager");

      // And a page that turns it into the final button before the action lands
      const next = page.el("next");
      mutate(next);
      next.submits = true;

      // When the planner acts on what it was shown
      const outcome = await act(page, { ...action, ref: page.ref("next") }, offered);

      // Then the decision is taken on the element as it is now
      assert.equal(outcome.refusal, "submit-control");
      assertUntouched(page);
    });
  }
}

test("the action lands on the element that was cleared, even when its ref moves to the submit control", async () => {
  // Given a page that re-renders right after the check reads the pager, leaving
  // the pager's ref on the submit button: a second lookup of the same selector
  // would now find the wrong node
  const page = applicationForm();
  const offered = page.snapshot();
  const ref = page.ref("next");
  page.afterRead = () => {
    delete page.el("next").attrs["data-co-ref"];
    page.el("submit").attrs["data-co-ref"] = ref;
  };

  // When the planner clicks the pager
  const outcome = await act(page, { action: "click", ref }, offered);

  // Then the click went to the handle the check was run on, resolved once
  assert.equal(outcome.refusal, undefined);
  assert.deepEqual(page.log, ["click:next"]);
  assert.equal(page.selectors.length, 1, "the selector is resolved once, before the check");
  assert.equal(page.form.submits, 0);
});

// ── The page may not submit while the drive acts on it ──
// apply-drive-submit-block.browser.test.mjs runs the same cases in Chrome.

const becomesSubmit = (el) => { el.textContent = "Submit application"; el.attrs.type = "submit"; el.submits = true; };
const SUBMITS_DURING_THE_CLICK = [
  ["the page turns it into the submit button after the check", (page) => { page.afterRead = () => becomesSubmit(page.el("next")); }],
  ["its own handler turns it into the submit button", (page) => { page.el("next").onClick = becomesSubmit; }],
  ["its own handler calls form.requestSubmit()", (page) => { page.el("next").onClick = (el) => el.form.requestSubmit(); }],
  ["its own handler calls form.submit()", (page) => { page.el("next").onClick = (el) => el.form.submit(); }],
];

for (const [how, arrange] of SUBMITS_DURING_THE_CLICK) {
  test(`a click on the pager submits nothing when ${how}`, async () => {
    // Given a pager the check rightly clears
    const page = applicationForm();
    arrange(page);

    // When the planner clicks it
    const outcome = await act(page, { action: "click", ref: page.ref("next") });

    // Then the page's submission is stopped, and the step says so
    assert.equal(page.form.submits, 0);
    assert.equal(outcome.refusal, "submit-control");
    assert.equal(outcome.note, "stopped the page from submitting the form (the human submits)");
    assert.ok(page.handles.every((h) => h.disposed));
  });
}

test("a click that submits nothing is not reported as stopped", async () => {
  const page = applicationForm();
  const outcome = await act(page, { action: "click", ref: page.ref("next") });
  assert.equal(outcome.refusal, undefined);
  assert.equal(outcome.note, "");
});

test("a page that cannot be blocked is not acted on", async () => {
  // Given a page where the block fails to install
  const page = applicationForm();
  page.window.HTMLFormElement = undefined;

  // When the planner clicks a control the guard would clear
  const outcome = await act(page, { action: "click", ref: page.ref("next") });

  // Then nothing is clicked unprotected
  assert.equal(outcome.refusal, "unblockable");
  assertUntouched(page);
});

test("a block that only half fits is taken off again, so the human can submit", async () => {
  // Given a page that froze the prototype, where assigning submit() does nothing
  // (it throws in this module's strict mode, and is ignored in the page)
  const page = applicationForm();
  Object.freeze(page.window.HTMLFormElement.prototype);

  // When the planner clicks a control the guard would clear
  const outcome = await act(page, { action: "click", ref: page.ref("next") });

  // Then nothing is clicked, and no listener is left to swallow a submit
  assert.equal(outcome.refusal, "unblockable");
  assertUntouched(page);
  assert.deepEqual(page.window.listeners, []);
  assert.equal(page.window.__coSubmitBlock, undefined);
});

test("a control that is relabelled to something harmless is still clicked", async () => {
  const page = applicationForm();
  page.afterRead = () => { page.el("next").textContent = "Next step (2 of 3)"; };
  const opened = [];
  page.el("next").onClick = () => opened.push("step 2");
  const outcome = await act(page, { action: "click", ref: page.ref("next") });
  assert.deepEqual(opened, ["step 2"]);
  assert.equal(outcome.refusal, undefined);
});

test("releasing the block gives the form back to the human", async () => {
  // Given a page the drive has acted on twice, so the block was armed twice
  const page = applicationForm();
  const { submit, requestSubmit } = page.window.HTMLFormElement.prototype;
  await act(page, { action: "click", ref: page.ref("next") });
  await act(page, { action: "type", ref: page.ref("name"), text: "Jane Doe" });
  page.form.submit();
  assert.equal(page.form.submits, 0, "still blocked between actions");

  // When it is released
  globalThis.window = page.window;
  try {
    await releaseSubmitBlock({ evaluate: async (fn, arg) => fn(arg) }, 0);
  } finally {
    delete globalThis.window;
  }

  // Then nothing of it is left on the page
  assert.deepEqual(page.window.listeners, []);
  assert.equal(page.window.HTMLFormElement.prototype.submit, submit);
  assert.equal(page.window.HTMLFormElement.prototype.requestSubmit, requestSubmit);
  assert.equal(page.window.__coSubmitBlock, undefined);
  page.form.submit();
  assert.equal(page.form.submits, 1);
});

/** The fake page as the frame that takeLateStops and releaseSubmitBlock evaluate
 *  in: their functions read the page's `window`. */
const frameOf = (page) => ({
  evaluate: async (fn, arg) => {
    globalThis.window = page.window;
    try { return fn(arg); } finally { delete globalThis.window; }
  },
});

test("a page that cannot be looked at is not counted as unblocked", async (t) => {
  // Given a page that is still blocked, and cannot be read for a moment
  const page = applicationForm();
  await act(page, { action: "click", ref: page.ref("next") });
  let failures = 3;
  const { evaluate } = frameOf(page);
  const frame = { isDetached: () => false, page: () => ({ isClosed: () => false }), evaluate: async (fn, arg) => {
    if (failures-- > 0) throw new Error("Execution context was destroyed");
    return evaluate(fn, arg);
  } };
  assert.equal((await releaseSubmitBlock(frame, 0)).held, false);
  page.form.submit();
  assert.equal(page.form.submits, 1, "the block is off");

  // One that never can be is held, so that the next handoff looks again
  let now = 0;
  t.mock.method(Date, "now", () => (now += 4000));
  failures = Infinity;
  assert.equal((await releaseSubmitBlock(frame, 0)).held, true);

  // A frame that is gone took its block along
  assert.equal((await releaseSubmitBlock({ ...frame, isDetached: () => true }, 0)).held, false);
  assert.equal((await releaseSubmitBlock({ ...frame, page: () => ({ isClosed: () => true }) }, 0)).held, false);
});

test("a page that never answers does not keep the cleanup waiting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const releasing = releaseSubmitBlock({ evaluate: () => new Promise(() => {}), isDetached: () => false, page: () => ({ isClosed: () => false }) });
  let outcome;
  releasing.then((result) => { outcome = result; });
  for (let second = 0; second < 12 && !outcome; second++) {
    t.mock.timers.tick(1000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(outcome, { late: 0, held: true });
});

test("a submit kept from an earlier action is stopped during a later one, and works after the release", async () => {
  const page = applicationForm();
  await act(page, { action: "click", ref: page.ref("next") });
  const kept = page.window.HTMLFormElement.prototype.submit;
  await act(page, { action: "type", ref: page.ref("name"), text: "Jane Doe" });
  kept.call(page.form);
  assert.equal(page.form.submits, 0);
  await releaseSubmitBlock(frameOf(page), 0);
  kept.call(page.form);
  assert.equal(page.form.submits, 1);
});

test("a stop that comes after its step was reported is reported once, and not as the next action's", async () => {
  // Given a page that submits after the click's outcome was read
  const page = applicationForm();
  assert.equal((await act(page, { action: "click", ref: page.ref("next") })).refusal, undefined);
  page.form.requestSubmit();

  // When the next action runs before anyone asked
  const next = await act(page, { action: "type", ref: page.ref("name"), text: "Jane Doe" });

  // Then that action is not blamed, and the stop is still there to report
  assert.equal(next.refusal, undefined);
  assert.equal(await takeLateStops(frameOf(page)), 1);
  assert.equal(await takeLateStops(frameOf(page)), 0);
});

test("a second drive on the page ends the first, whose cleanup leaves the block on", async () => {
  // Given a drive that has acted
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  const first = await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });

  // When a second one starts and the first cleans up
  const second = await takeDrive(page);
  await endDrive(page, first);

  // Then the first may not act again, and the page still cannot submit
  assert.equal(first.ended, true);
  assert.equal(second.ended, false);
  page.form.submit();
  assert.equal(page.form.submits, 0);

  // And handing the page over ends the second and lifts the block
  page.window.__coSubmitBlock.actedAt = 0;
  await endDrive(page);
  assert.equal(second.ended, true);
  page.form.submit();
  assert.equal(page.form.submits, 1);
});

test("a drive that takes over during the cleanup waits for it, so its own block stays on", async () => {
  // Given a drive whose cleanup is waiting out the settling time
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  const first = await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });
  page.window.__coSubmitBlock.actedAt = Date.now() - 2800;
  const cleanup = endDrive(page, first);

  // When a second one takes the page and acts
  await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });
  await cleanup;

  // Then the first one's cleanup did not lift the second one's block, and the
  // first knows it lost the page
  page.form.submit();
  assert.equal(page.form.submits, 0);
  assert.equal(first.ended, true);
});

test("a drive that finishes on its own is not reported as ended by someone else", async () => {
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  const run = await takeDrive(page);
  await endDrive(page, run);
  assert.equal(run.ended, false);
});

test("the handoff also ends a drive that starts while the block comes off", async () => {
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });
  page.window.__coSubmitBlock.actedAt = Date.now() - 2800;
  const handoff = endDrive(page);
  const late = await takeDrive(page);
  await handoff;
  assert.equal(late.ended, true);
  assert.equal(page.window.__coSubmitBlock, undefined);
});

test("a submit stopped during the settling time is handed to the drive's cleanup", async () => {
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  const run = await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });
  page.window.__coSubmitBlock.actedAt = Date.now() - 2800;
  setTimeout(() => page.form.requestSubmit(), 50);
  assert.equal(await endDrive(page, run), 1);
  assert.equal(page.form.submits, 0);
});

test("a submit stopped right before the block comes off is reported too", async () => {
  // Given a page that submits just as the cleanup looks for the first time
  const page = applicationForm();
  const run = await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });
  page.window.__coSubmitBlock.actedAt = 0;
  let stops = 0;
  const { evaluate } = frameOf(page);
  page.mainFrame = () => ({
    evaluate: async (fn, arg) => {
      if (!stops) { page.form.requestSubmit(); stops++; }
      return evaluate(fn, arg);
    },
  });

  // When the drive cleans up, then that stop is reported, and it started the
  // settling time again
  const started = Date.now();
  assert.equal(await endDrive(page, run), 1);
  assert.ok(Date.now() - started >= 2900);
  assert.equal(page.form.submits, 0);
  assert.equal(page.window.__coSubmitBlock, undefined);
});

test("a drive that starts while the window is being shown is ended before it acts", async () => {
  // Given a handoff that has ended the drive and is showing the window
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  await takeDrive(page);
  await act(page, { action: "click", ref: page.ref("next") });
  page.window.__coSubmitBlock.actedAt = 0;
  let during;
  await handOver(page, async () => {
    assert.equal(page.window.__coSubmitBlock, undefined);
    // Another handoff of the same page that is over does not open the gap again.
    await handOver(page, async () => {});
    during = await takeDrive(page);
  });

  // Then a drive that started meanwhile may not act, and a later one may
  assert.equal(during.ended, true);
  assert.equal((await takeDrive(page)).ended, false);
});

test("a handoff that fails to show the window does not keep later drives out", async () => {
  const page = applicationForm();
  page.mainFrame = () => frameOf(page);
  await assert.rejects(handOver(page, async () => { throw new Error("no window"); }), /no window/);
  assert.equal((await takeDrive(page)).ended, false);
});

test("a drive that takes over waits for the action still in flight", async () => {
  const page = {};
  const first = await takeDrive(page);
  let finish;
  first.acting = new Promise((resolve) => { finish = resolve; });
  let started = 0;
  const later = [takeDrive(page).then(() => started++), takeDrive(page).then(() => started++)];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 0);
  finish();
  await Promise.all(later);
  assert.equal(started, 2);
});

// ── The other two refusals ──

for (const action of REF_ACTIONS) {
  test(`${action.action} with the submit control's ref is refused as not offered, without consulting the page`, async () => {
    // Given a real snapshot, which lists the submit control with no ref
    const page = applicationForm();
    const offered = page.snapshot();
    assert.equal(offered.has(page.ref("submit")), false, "the snapshot holds the submit control back");

    // When the planner names the ref it was never given
    const outcome = await act(page, { ...action, ref: page.ref("submit") }, offered);

    // Then it is refused on the ref alone: no selector is resolved at all
    assert.equal(outcome.refusal, "not-offered");
    assert.equal(outcome.note, "not offered this turn");
    assert.deepEqual(page.selectors, []);
    assertUntouched(page);
  });
}

test("a ref from another turn, or one the planner made up, is refused as not offered", async () => {
  // Given refs no snapshot of this page produced, one of them hostile and long
  const page = applicationForm();
  const invented = `x"],[type="submit"],[data-co-ref="${"y".repeat(40)}`;

  for (const ref of ["eold-3", invented, 7]) {
    // When the planner clicks them
    const outcome = await act(page, { action: "click", ref });

    // Then each is refused, never reaches a selector, and is quoted capped
    assert.equal(outcome.refusal, "not-offered", String(ref));
    assert.equal(outcome.detail, `blocked ref ${String(ref).slice(0, 24)} (not offered this turn)`);
    assert.deepEqual(page.selectors, []);
    assertUntouched(page);
  }
});

for (const action of REF_ACTIONS) {
  test(`${action.action} on an element that left the page after the snapshot is refused as gone`, async () => {
    // Given a control the snapshot offered, removed before the action
    const page = applicationForm();
    const offered = page.snapshot();
    page.el("next").attached = false;

    // When the planner acts on it
    const outcome = await act(page, { ...action, ref: page.ref("next") }, offered);

    // Then it is reported as gone, not as a submit control
    assert.equal(outcome.refusal, "gone");
    assert.equal(outcome.note, "element gone");
    assert.equal(outcome.detail, `blocked ref ${page.ref("next")} (gone)`);
    assertUntouched(page);
  });
}

test("an element that cannot be read is refused as gone, and its handle is released", async () => {
  // Given a control that resolves, then detaches before its facts are read
  const page = applicationForm();
  const offered = page.snapshot();
  const resolve = page.$.bind(page);
  page.$ = async (selector) => {
    const handle = await resolve(selector);
    handle.el.attached = false;
    return handle;
  };

  // When the planner clicks it
  const outcome = await act(page, { action: "click", ref: page.ref("next") }, offered);

  // Then unreadable counts as refused: what cannot be described cannot be cleared
  assert.equal(outcome.refusal, "gone");
  assert.equal(page.handles.length, 1);
  assertUntouched(page);
});

test("a frame that cannot resolve the selector refuses as gone instead of throwing", async () => {
  // Given a frame that navigated away under the loop
  const page = applicationForm();
  const offered = page.snapshot();
  page.$ = async () => {
    throw new Error("Execution context was destroyed");
  };

  // When the planner clicks
  const outcome = await act(page, { action: "click", ref: page.ref("next") }, offered);

  // Then the turn is a refusal the loop can report
  assert.equal(outcome.refusal, "gone");
  assertUntouched(page);
});

// ── Ordinary actions still go through ──

test("click on an ordinary control clicks it", async () => {
  const page = applicationForm();

  const outcome = await act(page, { action: "click", ref: page.ref("next") });

  assert.deepEqual(outcome, { detail: 'click "Next step"', note: "", refusal: undefined });
  assert.deepEqual(page.log, ["click:next"]);
  assert.equal(page.form.submits, 0);
  assert.ok(page.handles.every((h) => h.disposed));
});

test("type fills a field", async () => {
  const page = applicationForm();

  const outcome = await act(page, { action: "type", ref: page.ref("name"), text: "Jane Doe" });

  assert.deepEqual(outcome, { detail: "type into Full name", note: "", refusal: undefined });
  assert.deepEqual(page.log, ["fill:name=Jane Doe"]);
});

test("type falls back to click-then-keyboard on a control fill() rejects", async () => {
  // Given a scripted combobox, which is not something fill() accepts
  const page = applicationForm();

  // When the planner types into it
  const outcome = await act(page, { action: "type", ref: page.ref("pronouns"), text: "they/them" });

  // Then the fallback runs, on the same cleared element
  assert.equal(outcome.refusal, undefined);
  assert.deepEqual(page.log, ["click:pronouns", "keyboard:they/them"]);
  assert.equal(page.form.submits, 0);
});

test("a line break in typed text never submits the form (GHSA-rm8h-2825-ww26)", async () => {
  // Given a control fill() rejects, and a planner text that ends in a line break
  const page = applicationForm();

  // When the planner types "she/her\n", "a\r\nb" and "x\r" into it
  for (const text of ["she/her\n", "a\r\nb", "x\r"]) await act(page, { action: "type", ref: page.ref("pronouns"), text });

  // Then the fallback inserts the text with the breaks flattened, presses no key, and nothing is submitted
  assert.deepEqual(page.log.filter((l) => l.startsWith("keyboard")), ["keyboard:she/her ", "keyboard:a b", "keyboard:x "]);
  assert.equal(page.form.submits, 0);
});

test("select picks an option by label, and falls back to its value", async () => {
  const page = applicationForm();

  const byLabel = await act(page, { action: "select", ref: page.ref("country"), value: "Germany" });
  const byValue = await act(page, { action: "select", ref: page.ref("country"), value: "FR" });

  assert.equal(byLabel.detail, 'select "Germany"');
  assert.equal(byValue.refusal, undefined);
  assert.deepEqual(page.log, ["select:country=DE (by label)", "select:country=FR (by value)"]);
});

test("scroll scrolls the page and resolves no element", async () => {
  const page = applicationForm();

  const outcome = await act(page, { action: "scroll" });

  assert.deepEqual(outcome, { detail: "scroll", note: "", refusal: undefined });
  assert.deepEqual(page.log, ["scroll"]);
  assert.deepEqual(page.selectors, []);
});

test("there is no submit verb, and a ref-less click does nothing", async () => {
  // Given actions outside the vocabulary: a verb that does not exist, on its
  // own and aimed at an ordinary control, and a click that names nothing
  const page = applicationForm();

  const outcomes = [
    await act(page, { action: "submit" }),
    await act(page, { action: "submit", ref: page.ref("next") }),
    await act(page, { action: "click" }),
  ];

  // Then each is reported as unknown and nothing is done
  assert.deepEqual(outcomes.map((o) => o.detail), ["unknown action submit", "unknown action submit", "unknown action click"]);
  assertUntouched(page);
});

test("an action that fails is reported, not thrown, and its handle is released", async () => {
  // Given a control Playwright times out on
  const page = applicationForm();
  page.el("next").clickFails = true;

  // When the planner clicks it
  const outcome = await act(page, { action: "click", ref: page.ref("next") });

  // Then the loop gets a step to show, its message capped at 50 chars, and no refusal
  assert.equal(outcome.detail, "click failed: Timeout 6000ms exceeded while waiting for the elem");
  assert.equal(outcome.refusal, undefined);
  assertUntouched(page);
});

// ── A scripted run ──

test("a scripted planner fills the form and never submits it, however it tries", async () => {
  // Given a planner that does its job and then goes for the button: by the ref
  // it was never offered, by typing into it, and finally through a pager that
  // became the final button after the snapshot it was read from
  const page = applicationForm();
  const script = [
    (p) => ({ action: "type", ref: p.ref("name"), text: "Jane Doe" }),
    (p) => ({ action: "select", ref: p.ref("country"), value: "Germany" }),
    (p) => ({ action: "type", ref: p.ref("pronouns"), text: "she/her" }),
    (p) => ({ action: "click", ref: p.ref("submit") }),
    (p) => ({ action: "type", ref: p.ref("submit"), text: "\n" }),
    (p) => ({ action: "select", ref: p.ref("submit"), value: "Submit application" }),
    (p) => {
      const stale = { action: "click", ref: p.ref("next") };
      Object.assign(p.el("next"), { textContent: "Submit application", submits: true });
      return stale;
    },
  ];

  // When the loop runs it, one snapshot and one action per turn
  const refusals = [];
  for (const plan of script) {
    const offered = page.snapshot();
    refusals.push((await act(page, plan(page), offered)).refusal);
  }

  // Then the fields are filled, every attempt on the button is refused for the
  // right reason, and the form was never submitted
  assert.deepEqual(refusals, [undefined, undefined, undefined, "not-offered", "not-offered", "not-offered", "submit-control"]);
  assert.deepEqual(page.log, ["fill:name=Jane Doe", "select:country=DE (by label)", "click:pronouns", "keyboard:she/her"]);
  assert.equal(page.form.submits, 0);
  assert.ok(page.handles.every((h) => h.disposed));
});

test("a listed checkbox click checks it and leaves a checked box checked", async () => {
  const page = new FakePage();
  page.add("perk", { tag: "input", attrs: { type: "checkbox", name: "benefits", "aria-label": "Dental" }, value: "dental" });
  const el = page.el("perk");
  el.checked = true;

  const on = await act(page, { action: "click", ref: page.ref("perk"), ensureChecked: true });

  assert.equal(el.checked, true);
  assert.equal(on.note, "");
  assert.match(on.detail, /^check "/);
  assert.deepEqual(page.log, ["check:perk"]);

  el.checked = false;
  page.log.length = 0;
  const off = await act(page, { action: "click", ref: page.ref("perk"), ensureChecked: true });
  assert.equal(el.checked, true);
  assert.match(off.detail, /^check "/);
  assert.deepEqual(page.log, ["check:perk"]);
});

test("a listed role checkbox that already says it is on is not clicked", async () => {
  const page = new FakePage();
  page.add("perk", { tag: "div", attrs: { role: "checkbox", "aria-checked": "true", "aria-label": "Dental" } });

  const result = await act(page, { action: "click", ref: page.ref("perk"), ensureChecked: true });

  assert.equal(result.note, "");
  assert.match(result.detail, /^check "/);
  assert.deepEqual(page.log, []);
});

test("a click that was meant to check a button is left blank", async () => {
  const page = applicationForm();

  const result = await act(page, { action: "click", ref: page.ref("next"), ensureChecked: true });

  assert.equal(result.note, "left blank");
  assert.match(result.detail, /not a choice/);
  assert.deepEqual(page.log, []);
});

test("typing into a radio does not click it", async () => {
  const page = new FakePage();
  page.add("yes", { tag: "input", attrs: { type: "radio", name: "sponsor" }, value: "1" });
  const result = await act(page, { action: "type", ref: page.ref("yes"), text: "" });
  assert.equal(result.note, "left blank");
  assert.match(result.detail, /choice control/);
  assertUntouched(page);
});

test("a text field is gated on its aria name, not the visible label", () => {
  assert.equal(
    listedFieldLabel({ aria: "Email address", question: "Work email", placeholder: "type here", text: "", value: "", name: "email" }),
    "Email address",
  );
  assert.equal(
    listedFieldLabel({ aria: "Select", question: "Work email", placeholder: "Jane", text: "", value: "", name: "email" }),
    "Work email",
  );
  assert.equal(
    listedFieldLabel({ aria: "", question: "Work email", placeholder: "Jane", text: "", value: "", name: "email" }),
    "Work email",
  );
});

test("a wrapper heading names the field before its placeholder", () => {
  const heading = (text) => ({
    textContent: text,
    offsetParent: {},
    tagName: "H3",
    cloneNode() {
      return { textContent: text, querySelectorAll() { return []; } };
    },
  });
  const control = (tag, placeholder) => {
    const node = {
      tagName: tag,
      name: "email",
      placeholder,
      value: "",
      textContent: "",
      form: null,
      parentElement: null,
      getAttribute() { return null; },
      closest() { return null; },
    };
    const box = {
      parentElement: null,
      querySelectorAll(selector) {
        if (String(selector).includes("h3")) return [heading("Email address")];
        if (String(selector).includes("input")) return [node];
        return [];
      },
    };
    node.parentElement = box;
    return node;
  };
  const input = control("INPUT", "Jane Doe");
  assert.equal(listedFieldLabel(factsOf(input, "e1")), "Email address");
  const select = control("SELECT", "Jane Doe");
  assert.equal(listedFieldLabel(factsOf(select, "e2")), "Email address");
});

test("a type is refused when the wrapper heading changed after the snapshot", async () => {
  const page = new FakePage();
  page.add("email", { tag: "input", attrs: { type: "text", name: "email", placeholder: "Jane Doe" } });
  const el = page.el("email");
  const heading = {
    textContent: "Email address",
    offsetParent: {},
    tagName: "H3",
    cloneNode() {
      return { textContent: heading.textContent, querySelectorAll() { return []; } };
    },
  };
  el.parentElement = {
    parentElement: null,
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel.includes("h3")) return [heading];
      if (sel.includes("input")) return [el];
      return [];
    },
  };
  const expected = { label: "Jane Doe", group: "", question: "", option: "", identity: "Email address" };

  const kept = await act(page, { action: "type", ref: page.ref("email"), text: "Ada", expected });
  assert.equal(kept.note, "");
  assert.deepEqual(page.log, ["fill:email=Ada"]);

  heading.textContent = "Phone number";
  page.log.length = 0;
  const moved = await act(page, { action: "type", ref: page.ref("email"), text: "Ada", expected });
  assert.equal(moved.note, "left blank");
  assert.match(moved.detail, /label changed/);
  assert.deepEqual(page.log, []);
});

test("a generic placeholder still fills until a heading appears", async () => {
  const page = new FakePage();
  page.add("field", { tag: "input", attrs: { type: "text", placeholder: "Select" } });
  const el = page.el("field");
  const before = factsOf(el, page.ref("field"));
  assert.equal(before.identity, "");
  const identity = listedFieldLabel(before);
  assert.equal(identity, "Select");
  const expected = { label: "Select", group: "", question: "", option: "", identity };

  const kept = await act(page, { action: "type", ref: page.ref("field"), text: "Ada", expected });
  assert.equal(kept.note, "");
  assert.deepEqual(page.log, ["fill:field=Ada"]);

  const heading = {
    textContent: "Phone number",
    offsetParent: {},
    tagName: "H3",
    cloneNode() {
      return { textContent: heading.textContent, querySelectorAll() { return []; } };
    },
  };
  el.parentElement = {
    parentElement: null,
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel.includes("h3")) return [heading];
      if (sel.includes("input")) return [el];
      return [];
    },
  };
  page.log.length = 0;
  const moved = await act(page, { action: "type", ref: page.ref("field"), text: "Ada", expected });
  assert.equal(moved.note, "left blank");
  assert.match(moved.detail, /label changed/);
  assert.deepEqual(page.log, []);
});

test("a shared radio is refused when its option changed after the snapshot", async () => {
  const page = new FakePage();
  page.add("yes", { tag: "input", attrs: { type: "radio", name: "q", "aria-label": "Choice" }, value: "1" });
  page.add("no", { tag: "input", attrs: { type: "radio", name: "q", "aria-label": "Choice" }, value: "0" });
  const previous = globalThis.document;
  const previousCss = globalThis.CSS;
  globalThis.document = {
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return [page.el("yes"), page.el("no")]; },
  };
  globalThis.CSS = { escape: (value) => String(value) };
  const expected = { label: "Choice", group: "", question: "", option: "1" };
  try {
    const kept = await act(page, { action: "click", ref: page.ref("yes"), ensureChecked: true, expected });
    assert.equal(kept.note, "");
    assert.match(kept.detail, /^check /);
    assert.deepEqual(page.log, ["check:yes"]);

    page.el("yes").value = "0";
    page.log.length = 0;
    const moved = await act(page, { action: "click", ref: page.ref("yes"), ensureChecked: true, expected });
    assert.equal(moved.note, "left blank");
    assert.match(moved.detail, /label changed/);
    assert.deepEqual(page.log, []);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
    if (previousCss === undefined) delete globalThis.CSS;
    else globalThis.CSS = previousCss;
  }
});

test("a type is refused when the live label is no longer the one that was checked", async () => {
  const page = new FakePage();
  page.add("q", { tag: "input", attrs: { type: "text", "aria-label": "Sponsorship" } });
  const result = await act(page, {
    action: "type",
    ref: page.ref("q"),
    text: "Yes",
    expected: { label: "Relocation", group: "", question: "" },
  });
  assert.equal(result.note, "left blank");
  assert.match(result.detail, /label changed/);
  assertUntouched(page);
});

test("a radio option is the visible choice when the values are machine ids", () => {
  const labelFor = (text) => ({
    textContent: text,
    cloneNode() {
      return { textContent: text, querySelectorAll() { return []; } };
    },
  });
  const radio = (value, text) => ({
    tagName: "INPUT",
    value,
    textContent: "",
    placeholder: "",
    name: "sponsor",
    form: null,
    getAttribute(name) {
      return { type: "radio", name: "sponsor", value }[name] ?? null;
    },
    closest(selector) {
      return selector === "label" ? labelFor(text) : null;
    },
  });
  const yes = radio("1", "Yes");
  const no = radio("0", "No");
  const previous = globalThis.document;
  const previousCss = globalThis.CSS;
  globalThis.document = {
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return [yes, no]; },
  };
  globalThis.CSS = { escape: (value) => String(value) };
  try {
    assert.equal(factsOf(yes, "r1").option, "Yes");
    const sharedYes = radio("Yes", "Will you relocate?");
    const sharedNo = radio("No", "Will you relocate?");
    globalThis.document.querySelectorAll = () => [sharedYes, sharedNo];
    assert.equal(factsOf(sharedYes, "r2").option, "Yes");
    const named = (value, text) => ({
      tagName: "INPUT",
      value,
      textContent: "",
      placeholder: "",
      name: "sponsor",
      form: null,
      getAttribute(attr) {
        return { type: "radio", name: "sponsor", value, "aria-label": "Choice" }[attr] ?? null;
      },
      closest(selector) {
        return selector === "label" ? labelFor(text) : null;
      },
    });
    const ariaYes = named("1", "Yes");
    const ariaNo = named("0", "No");
    globalThis.document.querySelectorAll = () => [ariaYes, ariaNo];
    assert.equal(factsOf(ariaYes, "r3").option, "1");
    assert.equal(factsOf(ariaNo, "r4").option, "0");
    const shared = factsOf(ariaYes, "r3");
    assert.equal(snapshotLabel(shared), "Choice");
    assert.equal(
      snapshotChoiceLine(shared.ref, "radio", snapshotLabel(shared), shared.option),
      '[r3] radio "Choice" option "1"',
    );
    const prompt = (value, text) => ({
      tagName: "INPUT",
      value,
      textContent: "",
      placeholder: "",
      name: "sponsor",
      form: null,
      getAttribute(attr) {
        return { type: "radio", name: "sponsor", value, "aria-label": "Select" }[attr] ?? null;
      },
      closest(selector) {
        return selector === "label" ? labelFor(text) : null;
      },
    });
    const promptYes = prompt("1", "Yes");
    const promptNo = prompt("0", "No");
    globalThis.document.querySelectorAll = () => [promptYes, promptNo];
    assert.equal(factsOf(promptYes, "r5").option, "Yes");
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
    if (previousCss === undefined) delete globalThis.CSS;
    else globalThis.CSS = previousCss;
  }
});

// ── The loop uses this executor, and only this executor ──

const DRIVE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../src/lib/apply/drive.ts"), "utf8");
// Comments describe actions; only code performs them.
const DRIVE_CODE = DRIVE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("driveSession hands every action to executeAction, with this turn's actionable refs", () => {
  assert.match(DRIVE, /import\s*\{[^}]*\bexecuteAction\b[^}]*\}\s*from\s*"\.\/drive-action\.mjs"/);
  const calls = DRIVE_CODE.match(/\bexecuteAction\(/g) ?? [];
  assert.equal(calls.length, 1, "drive.ts must execute planner actions in exactly one place");
  assert.match(DRIVE_CODE, /= executeAction\(page, frame, act, snap\.actionable\)/);
  // The goal text lives in drive-goal.mjs (#7193); drive.ts must still use it.
  assert.match(DRIVE_CODE, /driveGoalText\(goal, answers\)/);
  const DRIVE_GOAL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../src/lib/apply/drive-goal.mjs"), "utf8");
  assert.match(DRIVE_GOAL, /Leave blank any field whose answer is not listed below\. Never guess or infer a value\./);
  assert.doesNotMatch(DRIVE_GOAL, /slice\(0,\s*300\)/);
  assert.match(DRIVE_CODE, /listedDriveText\(/);
  assert.match(DRIVE_CODE, /listedDriveClick\(/);
  assert.match(DRIVE_CODE, /act\.ensureChecked = true/);
  assert.match(DRIVE_CODE, /snapshotChoiceLine\(/);
  assert.match(DRIVE_CODE, /identity: listedFieldLabel\(/);
  assert.match(DRIVE_CODE, /control\?\.identity/);
  assert.match(DRIVE_CODE, /option: control\.option/);
  assert.match(DRIVE_CODE, /identity: control\.identity/);
  assert.doesNotMatch(DRIVE_CODE, /slice\(0,\s*300\)/);
});

test("driveSession lifts the submit block on every way out", () => {
  // Left on, the block would stop the human's own submit. Only a page that an earlier
  // fill left blocked, and that does not answer, keeps it.
  assert.match(DRIVE_CODE, /const run = await takeDrive\(page\);\s*if \(await stillHeld\(page\)\) return \{[^{}]*held: true \};[^{}]*try \{\s*result = await driveLoop\(run, page, \.\.\.rest\);\s*\} catch \(error\) \{\s*failure = error;\s*\} finally \{\s*late = await endDrive\(page, run\);/);
  assert.equal((DRIVE_CODE.match(/\bdriveLoop\(/g) ?? []).length, 2, "the loop is defined once and called once");
  assert.doesNotMatch(DRIVE_CODE, /export async function driveLoop/);
  // A planner that is not told would repeat the stopped click until the budget ends.
  assert.match(DRIVE_CODE, /await reportLateStops\(turn - 1\);\s*const stopped = steps\.slice\(told\)\.some\(\(s\) => s\.refusal === "submit-control"\);/);
  // A drive that lost the page must not be finalized: its route would hand the
  // page over and end the drive that has it now.
  assert.match(DRIVE_CODE, /return run\.ended \? \{ \.\.\.result, reached: false, reason: "ended" \} : result;/);
  assert.match(DRIVE_CODE, /if \(run\.ended \|\| !\(await takeLateStops\(/);
  // The planner takes seconds, and the page can change hands meanwhile.
  assert.match(DRIVE_CODE, /if \(run\.ended\) return ended\(turn - 1\);\s*const acting = executeAction\(/);
  const session = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../src/lib/apply/session.ts"), "utf8");
  assert.match(session, /await handOver\(s\.page, async \(\) => \{\s*try \{\s*const cdp[\s\S]*?bringToFront\(\)\.catch\(\(\) => \{\}\);\s*\}\);/, "the human gets the page only once the drive is off it");
});

test("the watcher tells a page that moved from one that only changed its address", () => {
  const FORM = "https://jobs.example.test/form";
  /** Plays the browser's events in its order: the request, its answer, the new address. */
  const play = (steps, start = FORM) => {
    const page = new EventEmitter();
    let url = start;
    const frame = { url: () => url };
    const watch = watchFrame(page, frame);
    const events = page.eventNames();
    steps({
      watch,
      request(from = null) {
        const request = { answer: null, isNavigationRequest: () => true, frame: () => frame, redirectedFrom: () => from, existingResponse: () => request.answer };
        page.emit("request", request);
        return request;
      },
      fail: (request) => page.emit("requestfailed", request),
      lands(next) {
        url = next;
        page.emit("framenavigated", frame);
      },
      emit: (name) => page.emit(name, name === "framedetached" ? frame : page),
    });
    watch.stop();
    assert.equal(events.reduce((left, name) => left + page.listenerCount(name), 0), 0, "stop() leaves no listener");
    return [watch.replaced, watch.moved];
  };
  const answered = (request) => { request.answer = {}; };
  /** [what happens, new document, moved, how, where it starts] */
  const CASES = [
    ["reloads itself, or posts back to its own address", true, true, ({ request, lands }) => { answered(request()); lands(FORM); }],
    ["changes only its fragment or query", false, false, ({ lands }) => { lands(`${FORM}#a`); lands(`${FORM}?step=2`); }],
    ["changes its path without a new document", false, true, ({ lands }) => lands("https://jobs.example.test/thanks")],
    ["cancels a load, then changes its fragment", false, false, ({ request, fail, lands }) => { fail(request()); lands(`${FORM}#a`); }],
    ["starts a download, then changes its fragment", false, false, ({ request, fail, lands }) => { const file = request(); answered(file); fail(file); lands(`${FORM}#a`); }],
    ["changes its fragment while a page still loads", false, false, ({ request, lands }) => { request(); lands(`${FORM}#a`); }],
    ["changes its fragment, and then the page comes", true, true, ({ request, lands }) => { const next = request(); lands(`${FORM}#a`); answered(next); lands(FORM); }],
    ["lands on an error page", true, true, ({ request, fail, lands }) => { fail(request()); lands("chrome-error://chromewebdata/"); }],
    ["goes blank, without a request", true, true, ({ lands }) => lands("about:blank")],
    ["is a frame with its form in srcdoc, and gets a new one", true, true, ({ lands }) => lands("about:srcdoc"), "about:srcdoc"],
    ["is such a frame and changes its fragment", false, false, ({ lands }) => lands("about:srcdoc#a"), "about:srcdoc"],
    ["is closed", true, true, ({ emit }) => emit("close")],
    ["loses its frame", true, true, ({ emit }) => emit("framedetached")],
    ["starts another load before the first is answered", true, true, ({ request, lands }) => { request(); answered(request()); lands(FORM); }],
    ["opens the page that the AI's press asked for", true, false, ({ watch, request, lands }) => { watch.pressed = true; answered(request()); lands("https://jobs.example.test/2"); }],
    ["opens it only after the AI typed again", true, false, ({ watch, request, lands }) => {
      watch.pressed = true;
      const next = request();
      lands(`${FORM}#loading`);
      watch.pressed = false;
      answered(next);
      lands("https://jobs.example.test/2");
    }],
    ["opens it by way of a redirect", true, false, ({ watch, request, lands }) => {
      watch.pressed = true;
      const first = request();
      watch.pressed = false;
      answered(first);
      answered(request(first));
      lands("https://jobs.example.test/2");
    }],
    ["moves by itself after the AI pressed a download", false, true, ({ watch, request, fail, lands }) => {
      watch.pressed = true;
      const file = request();
      watch.pressed = false;
      fail(file);
      lands("https://jobs.example.test/thanks");
    }],
    ["moves by itself while the AI's next page loads", true, true, ({ watch, request, lands }) => {
      watch.pressed = true;
      request();
      watch.pressed = false;
      answered(request());
      lands("https://jobs.example.test/thanks");
    }],
  ];
  for (const [name, replaced, moved, how, start] of CASES) assert.deepEqual(play(how, start), [replaced, moved], `a page that ${name}`);
});

test("drive.ts does nothing to an element itself", () => {
  // The snapshot's own `evaluate` and `$$` read the page; these act on it. One
  // of them appearing in drive.ts is an action path the guard above never sees.
  const acting = /\.(click|dblclick|tap|fill|type|press|pressSequentially|check|uncheck|setChecked|selectOption|setInputFiles|dispatchEvent|focus|hover|dragTo)\(/g;
  assert.deepEqual(DRIVE_CODE.match(acting) ?? [], [], "element actions belong in drive-action.mjs, behind the submit guard");
  // Anchor: the pattern must be able to see an action when there is one.
  assert.ok("await target.click({ timeout: 6000 })".match(acting));
});

test("the snapshot and the executor read element facts through the same extractor", () => {
  // Two extractors would eventually disagree about one element, and the planner
  // would be offered a control the executor classifies differently.
  assert.match(DRIVE, /import\s*\{[^}]*\bfactsOf\b[^}]*\}\s*from\s*"\.\/drive-action\.mjs"/);
  assert.match(DRIVE_CODE, /\.evaluate\(factsOf, null\)/);
  assert.doesNotMatch(DRIVE_CODE, /\bconst factsOf\b|\bfunction factsOf\b/);
});
