/**
 * drive-action.mjs — the agentic drive loop's action executor: the one place a
 * planner action is turned into something done to the page
 * (`web/src/lib/apply/drive.ts` calls it once per turn).
 *
 * NEVER-SUBMIT is enforced here at runtime. `submit-guard.mjs` is the rule
 * ("would clicking this submit the application?"); this is where the rule is
 * applied, on the element as it is at the moment of acting, and where a later
 * edit can drop it without touching the rule: a new action branch that skips the
 * check, a selector resolved again after it, a fallback that acts on an element
 * the main path refused.
 *
 * Plain .mjs (same pattern as submit-guard.mjs / exit.mjs) so `node --test`
 * imports it without the planner, the CLI spawn or the `@/` alias loader, and
 * drives it against a fake page: tests/lib/apply-drive.test.mjs.
 */

import { CJK_IN_FORM_RX, CJK_SUBMIT_RX, IN_FORM_RX, isSubmitControl, snapshotLabel, SUBMIT_RX } from "./submit-guard.mjs";

/**
 * What the guard decides on, read from the live DOM. See submit-guard.mjs.
 *
 * @typedef {{ ref: string, tag: string, type: string, role: string, inForm: boolean,
 *             aria: string, placeholder: string, text: string, value: string,
 *             name: string, title: string, alt: string, group: string, question: string,
 *             option: string, identity: string }} ElementFacts
 */

/**
 * One planner action, as parsed from its reply.
 *
 * @typedef {{ action: string, ref?: string, text?: string, value?: string,
 *            expected?: { label?: string, group?: string, question?: string, option?: string, identity?: string },
 *            ensureChecked?: boolean }} DriveAction
 */

/**
 * What executing one action came to. `refusal` is set only when the action was
 * refused, or when the page tried to submit because of it and was stopped; `note` is its human sentence ("" when there is nothing to add).
 *
 * @typedef {{ detail: string, note: string,
 *             refusal?: import("./issue").DriveStep["refusal"] }} ActionOutcome
 */

/** Read one element's facts, in the page. Defined once, at the top level, and
 *  handed to Playwright as the pageFunction for both call sites: the snapshot
 *  that decides which elements the planner may address, and the re-check the
 *  action path runs on the handle it is about to act on. Two extractors would
 *  eventually disagree, and the disagreement is the bug.
 *
 *  Playwright serialises it by source and runs it in the page, so it closes over
 *  nothing here — everything it needs is the element and its ref.
 *
 *  @param {Element} el
 *  @param {string | null} ref
 *  @returns {ElementFacts} */
export const factsOf = (el, ref) => {
  const field = /** @type {HTMLInputElement} */ (el);
  const tag = el.tagName.toLowerCase();
  const flat = (/** @type {string | null} */ s) => (s || "").replace(/\s+/g, " ").trim();
  // The accessible name, not just the attribute: a control named through
  // aria-labelledby has no aria-label at all, and reading only the attribute
  // would leave the guard classifying an empty string.
  let aria = flat(el.getAttribute("aria-label"));
  if (!aria) {
    const ids = flat(el.getAttribute("aria-labelledby")).split(" ").filter(Boolean);
    aria = flat(ids.map((id) => document.getElementById(id)?.textContent || "").join(" ")).slice(0, 200);
  }
  const labelText = (node) => {
    const id = node.getAttribute("id");
    const external = id && typeof document !== "undefined" ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    const wrap = node.closest("label");
    const host = external || wrap;
    if (!host) return "";
    const copy = host.cloneNode(true);
    copy.querySelectorAll("input, select, textarea, button").forEach((control) => control.remove());
    return flat(copy.textContent).slice(0, 200);
  };
  const ownLabel = labelText(el);
  // Extraction names a choice from aria-label before the visible label. A
  // shared accessible name is the question, so the value is the choice. A
  // UUID or a generic prompt is not a name, and the visible label is used.
  const usable = (s) => {
    const t = flat(s);
    if (!t) return "";
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return "";
    if (/^(start typing|select\b|choose|search\b|type\b|--|please select|e\.?g\.?)/i.test(t)) return "";
    return t.slice(0, 200);
  };
  const choiceLabel = (node) => {
    const named = usable(node.getAttribute("aria-label"));
    if (named) return named;
    const ids = flat(node.getAttribute("aria-labelledby")).split(" ").filter(Boolean);
    if (ids.length && typeof document !== "undefined") {
      const fromIds = usable(ids.map((id) => document.getElementById(id)?.textContent || "").join(" "));
      if (fromIds) return fromIds;
    }
    return labelText(node);
  };
  const option = (() => {
    const type = flat(el.getAttribute("type")).toLowerCase();
    if (type !== "radio" && type !== "checkbox") return "";
    const value = flat(field.value);
    const name = field.name || "";
    const ownChoice = choiceLabel(el);
    let labels = [ownChoice];
    if (name && typeof document !== "undefined") {
      // One form's group only, as extraction groups them: a same-name control
      // in another form is not an option of this question.
      const nodes = Array.from(document.querySelectorAll(`input[type="${CSS.escape(type)}"][name="${CSS.escape(name)}"]`))
        .filter((node) => node.form === field.form);
      if (nodes.length) labels = nodes.map((node) => choiceLabel(node));
    }
    const shared = labels.length > 1 && labels.every((text) => text && text === labels[0]);
    // Same rule as extract: a shared label is the question, so the value is the
    // choice. Distinct labels are the choices themselves.
    if (!ownChoice || ownChoice === name || (shared && value)) return (value || ownChoice).slice(0, 200);
    return (ownChoice || value).slice(0, 200);
  })();
  // Same order as extraction's labelFor. A heading in the field wrapper is the
  // name when the control has no aria name and no label element. Placeholder
  // and the input name come after that, so they cannot hide the heading.
  const pure = (node) => {
    if (!node) return "";
    if (typeof node.cloneNode !== "function") return flat(node.textContent);
    const copy = node.cloneNode(true);
    if (copy.querySelectorAll) copy.querySelectorAll("input, select, textarea, option, button, [role=option]").forEach((control) => control.remove());
    return flat(copy.textContent);
  };
  const shown = (node) => {
    // Same rule as extractForm's isVisibleNode: a visibility:hidden label keeps
    // its layout box, and naming a field after it would make the two paths
    // disagree on the field, so its listed answer would be refused.
    if (typeof getComputedStyle === "function" && getComputedStyle(node).visibility === "hidden") return false;
    let current = node;
    const body = typeof document !== "undefined" ? document.body : null;
    while (current && current !== body) {
      if (current.offsetParent != null) return true;
      if (typeof getComputedStyle !== "function") return false;
      if (getComputedStyle(current).display !== "contents") return false;
      current = current.parentElement;
    }
    return body != null && current === body;
  };
  const otherControl = (container) => {
    if (!container?.querySelectorAll) return false;
    const ownName = field.name || "";
    for (const node of Array.from(container.querySelectorAll("input, textarea, select"))) {
      if (node === el) continue;
      const nodeType = flat(node.getAttribute?.("type")).toLowerCase();
      const nodeTag = String(node.tagName || "").toLowerCase();
      if (nodeTag === "input" && ["hidden", "submit", "button", "image", "reset"].includes(nodeType)) continue;
      // The same rule as extraction's isEligibleControl: a control with no box
      // or one hidden with visibility:hidden is not another question. A styled
      // radio or checkbox hides its own input, so it still counts while one of
      // its labels or its parent renders.
      const hiddenStyle = (n) => typeof getComputedStyle === "function" && getComputedStyle(n).visibility === "hidden";
      if (node.offsetParent == null || hiddenStyle(node)) {
        if (nodeType !== "radio" && nodeType !== "checkbox") continue;
        const rendered = (proxy) =>
          !!proxy && (typeof proxy.getClientRects !== "function" || proxy.getClientRects().length > 0) && !hiddenStyle(proxy);
        const labels = Array.from(node.labels ?? []);
        if (!labels.some(rendered) && !rendered(node.parentElement)) continue;
      }
      if (typeof node.closest === "function" && node.closest('[class*="autofill" i]')) continue;
      if (nodeType === "radio" && ownName && (node.name || "") === ownName) continue;
      const shell = typeof node.closest === "function" && node.closest('[class*="select__"], .select-shell');
      if (shell && node.getAttribute?.("role") !== "combobox" && el.getAttribute("role") === "combobox") continue;
      return true;
    }
    return false;
  };
  const firstShown = (container, selector) => {
    if (!container?.querySelectorAll) return "";
    const lab = Array.from(container.querySelectorAll(selector)).find((node) => shown(node));
    return lab ? usable(pure(lab)) : "";
  };
  const identity = (() => {
    const named = usable(aria);
    if (named) return named;
    const fromLabel = usable(ownLabel);
    if (fromLabel) return fromLabel;
    const grp = typeof el.closest === "function"
      ? el.closest('[class*="field-entry" i], [class*="fieldEntry" i], [class*="form-group" i], [class*="question" i], [class*="field__" i], [class*="__field" i], fieldset, [class*="field" i]')
      : null;
    if (grp && !otherControl(grp)) {
      const fromGroup = firstShown(grp, 'label, legend, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i]');
      if (fromGroup) return fromGroup;
    }
    let parent = el.parentElement;
    for (let i = 0; i < 4 && parent; i += 1, parent = parent.parentElement) {
      if (otherControl(parent)) break;
      const fromParent = firstShown(parent, 'label, legend, [class*="label" i], [class*="title" i], h3, h4, h5');
      if (fromParent) return fromParent;
    }
    return usable(field.placeholder) || usable(field.name);
  })();
  return {
    ref: ref || el.getAttribute("data-co-ref") || "",
    tag,
    type: flat(el.getAttribute("type")).toLowerCase(),
    role: flat(el.getAttribute("role")).toLowerCase() || (tag === "a" ? "link" : tag),
    // `.form` also covers a control placed outside its form by form="id".
    inForm: Boolean(field.form) || el.closest("form") !== null,
    aria,
    placeholder: field.placeholder || "",
    // Capped here, not in Node: a [role="button"] can wrap a whole section, and
    // 70 of those would cross the wire in full every turn. Well above the 80
    // chars the snapshot line keeps, but still a cap ahead of classification:
    // a submit phrase past character 200 of an unusually large clickable is
    // invisible to isSubmitControl. Accepted: the alternative is unbounded text
    // per element every turn, or classifying inside the page.
    text: flat(el.textContent).slice(0, 200),
    value: field.value || "",
    name: field.name || "",
    // Classification only (see submit-guard.mjs): they name an icon-only
    // control that carries nothing else, and never reach the snapshot line.
    // Same 200-char cap and the same caveat as `text` above.
    title: flat(el.getAttribute("title")).slice(0, 200),
    alt: flat(el.getAttribute("alt")).slice(0, 200),
    group: (() => {
      const rg = el.closest("[role=radiogroup], fieldset");
      if (!rg) return "";
      const own = flat(rg.getAttribute("aria-label"));
      if (own) return own.slice(0, 200);
      const ids = flat(rg.getAttribute("aria-labelledby")).split(" ").filter(Boolean);
      const named = flat(ids.map((id) => document.getElementById(id)?.textContent || "").join(" "));
      if (named) return named.slice(0, 200);
      return flat(rg.querySelector("legend")?.textContent || "").slice(0, 200);
    })(),
    question: ownLabel,
    option,
    identity,
  };
};

function usableName(text) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return "";
  if (/^(start typing|select\b|choose|search\b|type\b|--|please select|e\.?g\.?)/i.test(t)) return "";
  return t.slice(0, 200);
}

/** The name extraction would give a text field. factsOf stores that name on
 *  `identity`, including a heading in the field wrapper. A partial fact falls
 *  back to the aria name, then the visible label, then the snapshot.
 *
 * @param {ElementFacts | { aria?: string, question?: string, identity?: string }} [facts]
 * @returns {string}
 */
export function listedFieldLabel(facts) {
  return facts?.identity || usableName(facts?.aria) || usableName(facts?.question) || snapshotLabel(facts || {});
}

/**
 * One snapshot line. When the option differs from the label, name it. Two
 * radios that share an accessible name would otherwise look identical, and
 * the planner could not tell which value it is clicking.
 *
 * @param {string} ref
 * @param {string} kind
 * @param {string} label
 * @param {string} [option]
 * @returns {string}
 */
export function snapshotChoiceLine(ref, kind, label, option) {
  const choice = option && option !== label ? ` option "${option}"` : "";
  return `[${ref}] ${kind} "${label}"${choice}`;
}

/** The submit wording, as the page can use it: armSubmitBlock runs there and
 *  closes over nothing. Same terms as the guard, so the two cannot disagree. */
const SUBMIT_WORDING = { always: [SUBMIT_RX, CJK_SUBMIT_RX], inForm: [IN_FORM_RX, CJK_IN_FORM_RX] };

/** Stop the element's page from submitting a form, and watch the control the
 *  guard is about to clear. Runs in the page, like factsOf.
 *
 *  Reading the element and then clicking it leaves two gaps no reading can close:
 *  Playwright waits for a disabled or covered control, and the page can turn it
 *  into the submit button meanwhile; and a pager's own handler can do the same
 *  during the click, whose default action then submits the form (one button
 *  whose type follows the step, a common React shape). So the page itself refuses:
 *  - a gesture on the watched control once it has become a submit control, and a
 *    click on any form's own submit button, before the form's handlers see it;
 *  - every submit event, `form.submit()` and `form.requestSubmit()`;
 *  - a navigation of this window that a form started, for a `submit` that the page
 *    saved before the first action.
 *
 *  The block outlives the action, because a handler can validate first and submit
 *  a moment later. releaseSubmitBlock() lifts it before the human takes over. A
 *  navigation drops it, and the next action arms the new page.
 *
 *  Fill (session.ts) arms it with no `el`: its fields come from the form that was
 *  read, so there is no control to watch. It also opens menus and picks options,
 *  and those can be buttons without a type, which submit unless the page stops them.
 *  Only their click goes through, and the submit event is what refuses.
 *
 *  A page that rewrites itself loses every listener on its window, so the methods
 *  that do it, document.open(), write() and writeln(), put these back.
 *
 *  Not covered, because no form submission passes through here: a handler that
 *  sends the application with its own request from a control that never read as a
 *  submit control, or from a listener it put on the window before the first action;
 *  a form in another frame or window, and a saved `submit` on a form that targets
 *  one; and a form that sends itself with its own request or to another window from
 *  a script inside a write(), or after a rewrite through a method the page saved
 *  or locked.
 *
 *  @param {Element | null} el
 *  @param {{ always: RegExp[], inForm: RegExp[] }} [wording] needed with `el` */
export const armSubmitBlock = (el, wording = { always: [], inForm: [] }) => {
  const win = /** @type {any} */ (el ? el.ownerDocument.defaultView : window);
  // A stop nobody has reported yet belongs to the step before, so it is carried
  // apart from this action's own count.
  const previous = win.__coSubmitBlock;
  const late = previous ? previous.late + previous.stopped - previous.read : 0;
  // A page can lock these methods between two steps: a frozen prototype ignores the
  // assignment instead of throwing. So ask before the block of the step before comes
  // off, and leave that one on, since the answers so far are still on the page.
  const form = win.HTMLFormElement.prototype;
  const takes = (/** @type {string} */ name) => {
    const own = form[name];
    const probe = () => {};
    form[name] = probe;
    const took = form[name] === probe;
    // Also when not: a page's own setter may have kept the probe in a wrapper.
    form[name] = own;
    return took;
  };
  if (previous) previous.actedAt = Date.now();
  if (!["submit", "requestSubmit"].every(takes)) throw new Error("form submission cannot be blocked on this page");
  previous?.release();
  const field = /** @type {HTMLInputElement} */ (el);
  const reading = () => !el ? "" : [
    el.getAttribute("aria-label"),
    el.getAttribute("title"),
    // The value of a button is its label. The value of a field is the answer.
    el.tagName === "INPUT" ? field.value : "",
    el.textContent,
  ].map((s) => (s || "").normalize("NFC").replace(/\s+/g, " ").trim()).join("\n");
  const pressable = !!el && el.matches('button, a, input[type="button"], input[type="reset"], [role="button"], [role="link"]');
  const cleared = pressable ? reading() : "";
  // `.type` and not the attribute: a button that lost its type submits its form.
  const submitsForm = (/** @type {any} */ node) =>
    (node.tagName === "BUTTON" || node.tagName === "INPUT") && (node.type === "submit" || node.type === "image") && !!node.form;
  const becameSubmit = () => {
    if (!el) return false;
    if (submitsForm(el)) return true;
    const label = reading();
    // A new label alone is not a submit: a menu button may turn from Open to
    // Close under the pointer. It has to read as one.
    if (!pressable || label === cleared) return false;
    const terms = field.form || el.closest("form") ? [...wording.always, ...wording.inForm] : wording.always;
    return label.split("\n").some((name) => terms.some((rx) => rx.test(name)));
  };
  // A stop starts the settling time again: a page that is still trying would
  // submit as soon as the block is off.
  const count = (/** @type {any} */ on) => {
    on.stopped++;
    on.actedAt = Date.now();
  };
  const stop = (/** @type {Event} */ event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    count(block);
  };
  const onGesture = (/** @type {Event} */ event) => {
    const path = event.composedPath();
    // The submit event of a form in a shadow root never reaches the window. The
    // click on its button does.
    const menu = (/** @type {any} */ node) => !el && !!node.closest('[role="option"], .select__option, [role="combobox"]') && node.form.getRootNode() === win.document;
    const refused = (/** @type {any} */ node) => submitsForm(node) && !menu(node);
    if ((!!el && path.includes(el) && becameSubmit()) || (event.type === "click" && path.some(refused))) stop(event);
  };
  // A page can keep one of these from an earlier action. So each asks whether ANY
  // block is on now, not whether its own is: it stops during a later action, and
  // passes the call on once the human has the page.
  const guarded = (/** @type {Function} */ original) => /** @this {unknown} */ function (/** @type {unknown[]} */ ...args) {
    const current = win.__coSubmitBlock;
    if (!current) return original.apply(this, args);
    count(current);
  };
  // A page may have a global of its own called `navigation`.
  const navigation = win.Navigation && win.navigation instanceof win.Navigation ? win.navigation : null;
  // The last look, for a submission that got past the rest. A link is not one.
  const onNavigate = (/** @type {any} */ event) => {
    const source = event.sourceElement;
    if (event.formData || source instanceof win.HTMLFormElement || (source && submitsForm(source))) stop(event);
  };
  const gesture = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];
  // Adding a listener that is still there does nothing.
  const listen = () => {
    for (const type of gesture) win.addEventListener(type, onGesture, true);
    win.addEventListener("submit", stop, true);
  };
  // The page's own call runs first and as it is: what it refuses, ignores or throws
  // stays the browser's business. A new page's scripts run inside it, so until it
  // returns, the navigation listener is the only one there.
  const relisting = (/** @type {Function} */ original) => /** @this {unknown} */ function (/** @type {unknown[]} */ ...args) {
    try {
      return original.apply(this, args);
    } finally {
      win.__coSubmitBlock?.listen();
    }
  };
  // The browser's own methods, two prototypes up. The document's own properties are
  // the page's, and so is a global called `Document`.
  const page = Object.getPrototypeOf(Object.getPrototypeOf(win.document));
  /** @type {[any, string, (original: Function) => Function][]} */
  const wraps = [[form, "submit", guarded], [form, "requestSubmit", guarded], [page, "open", relisting], [page, "write", relisting], [page, "writeln", relisting]];
  const swaps = wraps.map(([on, name, wrap]) => ({ on, name, original: on[name], held: wrap(on[name]) }));
  const block = {
    stopped: 0,
    // How many of `stopped` an outcome has already reported, and the unreported
    // ones of earlier blocks.
    read: 0,
    late,
    actedAt: Date.now(),
    listen,
    release: () => {
      // First, since the wrapped methods pass everything on once it is gone.
      delete win.__coSubmitBlock;
      for (const type of gesture) win.removeEventListener(type, onGesture, true);
      win.removeEventListener("submit", stop, true);
      navigation?.removeEventListener("navigate", onNavigate);
      for (const { on, name, original, held } of swaps) if (on[name] === held) on[name] = original;
    },
  };
  // Every submission is blocked or none is: half a block would not protect the
  // human's application, and one that nobody can find to release would stop the
  // human's own submit.
  win.__coSubmitBlock = block;
  try {
    listen();
    navigation?.addEventListener("navigate", onNavigate);
    // submit() fires no event at all, so the method itself has to refuse. A page can
    // be blocked without the document's, which only matter if it rewrites itself.
    for (const { on, name, held } of swaps) on[name] = held;
  } catch (error) {
    block.release();
    throw error;
  }
};

/** How many submissions the block stopped since it was armed. Runs in the page,
 *  when the action is over, so it also starts the settling time: Playwright can
 *  wait seconds before it clicks. Waits `ms` first when there are none yet, for a
 *  handler that submits from a later task.
 *
 *  @param {Element} el
 *  @param {number} ms
 *  @returns {Promise<number>} */
export const stoppedSubmits = async (el, ms) => {
  const block = /** @type {any} */ (el.ownerDocument.defaultView)?.__coSubmitBlock;
  if (!block) return 0;
  block.actedAt = Date.now();
  if (!block.stopped && ms) await new Promise((resolve) => setTimeout(resolve, ms));
  block.read = block.stopped;
  return block.stopped;
};

/** Submissions stopped after the outcome of the action behind them was read.
 *  Each one is returned once.
 *
 *  @param {import("playwright-core").Frame} frame
 *  @returns {Promise<number>} */
export async function takeLateStops(frame) {
  const count = await frame.evaluate(() => {
    const block = /** @type {any} */ (window).__coSubmitBlock;
    if (!block) return 0;
    const unread = block.late + block.stopped - block.read;
    block.late = 0;
    block.read = block.stopped;
    return unread;
  }).catch(() => 0);
  return typeof count === "number" ? count : 0;
}

/** How long the block stays on after the last action, and after the last submission
 *  it stopped. A page that validates over the network submits a moment after the
 *  click. */
const SETTLE_MS = 3000;

/** When to stop waiting for a page that keeps trying to submit. */
const MAX_SETTLE_MS = 10_000;

/** How long a look may take to answer. */
const ANSWER_MS = 1000;

/** How soon to look again at a page that could not be read. */
const RETRY_MS = 250;

/** Lift the block once the page is quiet. The human submits from this same page, so
 *  this has to run on every way out of the drive: see endDrive().
 *
 *  A page that never goes quiet keeps the block: without it, the application would
 *  be sent at the page's next try. `held` says so, and such a page must not be
 *  shown to the human, who could not submit it either. Neither must one that could
 *  not be read all that time, since its block may still be on.
 *
 *  @param {import("playwright-core").Frame} frame
 *  @param {number} [settleMs]
 *  @returns {Promise<{ late: number, held: boolean }>} `late` counts the stops nobody
 *    has reported, those of the settling time included: the count goes away with
 *    the block */
export async function releaseSubmitBlock(frame, settleMs = SETTLE_MS) {
  const giveUp = Date.now() + MAX_SETTLE_MS;
  // One step reads the count, sees that the page is quiet and lifts the block: a
  // submission stopped in between would go unreported.
  // A busy page answers late, maybe after we gave up. By then we said that the block
  // is on, so such a look changes nothing.
  const look = () => frame.evaluate(({ ms, until }) => {
    const block = /** @type {any} */ (window).__coSubmitBlock;
    if (!block) return null;
    // The browser's own clock: a page can change what Date.now() says.
    if (new File([], "").lastModified > until) return undefined;
    const left = block.actedAt + ms - Date.now();
    if (left <= 0) block.release();
    const late = block.late + block.stopped - block.read;
    block.late = 0;
    block.read = block.stopped;
    return { left, late };
  }, { ms: settleMs, until: giveUp + ANSWER_MS / 2 });
  let late = 0;
  for (;;) {
    // A navigation can interrupt a look. The new page has no block, but the
    // navigation may also have been abandoned, so look again. A frame or page that
    // is gone took its block along.
    // A page that is busy for good never answers.
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const seen = await Promise.race([
      look().catch(() => (frame.isDetached() || frame.page().isClosed() ? null : undefined)),
      new Promise((resolve) => { timer = setTimeout(resolve, giveUp + ANSWER_MS - Date.now(), undefined); }),
    ]);
    clearTimeout(timer);
    if (typeof seen?.late === "number") late += seen.late;
    if (seen === null || (seen && !(seen.left > 0))) return { late, held: false };
    const now = Date.now();
    if (now >= giveUp) return { late, held: true };
    await new Promise((resolve) => setTimeout(resolve, Math.min(seen ? Math.min(seen.left, settleMs) : RETRY_MS, giveUp - now)));
  }
}

/** Follow where a frame goes, as the browser reports it. The page itself is not asked:
 *  it may never answer, and one that can't be read need not have moved.
 *
 *  `replaced` means a new document came, or the frame or its page went away. `moved`
 *  means that, or another path in the same document: the application may have been
 *  sent then. In the same document, a change of the query or the fragment alone is no
 *  move. Set `pressed` from the AI's press of a link or button until its next action on
 *  a control: where that press leads is the next page of the form, so it does not count
 *  as moved.
 *
 *  @typedef {{ replaced: boolean, moved: boolean, pressed: boolean, stop: () => void }} FrameWatch
 *  @param {import("playwright-core").Page} page
 *  @param {import("playwright-core").Frame} frame
 *  @param {() => boolean} [closedHere] whether career-ops closed the page itself, as it
 *    does when it refuses a site: the page did not go anywhere then
 *  @returns {FrameWatch} */
export function watchFrame(page, frame, closedHere) {
  const placeNow = () => {
    try {
      const { protocol, host, pathname, href } = new URL(frame.url());
      return { site: `${protocol}//${host}`, path: pathname, href };
    } catch {
      return { site: "", path: frame.url(), href: frame.url() };
    }
  };
  let place = placeNow();
  /** The latest request for a new document, until that comes or the request fails. The
   *  old document can still change its own address meanwhile.
   *  @type {{ request: import("playwright-core").Request, pressed: boolean } | null} */
  let loading = null;
  const onRequest = (/** @type {import("playwright-core").Request} */ request) => {
    if (!request.isNavigationRequest() || request.frame() !== frame) return;
    // A redirect belongs to the request that it answers.
    const redirected = loading && request.redirectedFrom() === loading.request;
    loading = { request, pressed: redirected && loading ? loading.pressed : watch.pressed };
  };
  // Cancelled, or answered with a download: the document stays.
  const onFailed = (/** @type {import("playwright-core").Request} */ request) => {
    if (loading?.request === request) loading = null;
  };
  const onNavigated = (/** @type {import("playwright-core").Frame} */ navigated) => {
    if (navigated !== frame) return;
    const next = placeNow();
    // A new document comes after the answer to its request. An error page or a blank
    // one has no answer, but no document can give itself another site. A blank frame,
    // or one with its form in `srcdoc`, is filled anew at the same address. If its page
    // only calls history.replaceState() there, that looks the same and counts too.
    const answered = loading?.request.existingResponse() ? loading : null;
    const again = next.site === "about://" && next.href === place.href;
    const arrived = !!answered || next.site !== place.site || again;
    if (arrived) watch.replaced = true;
    if ((arrived || next.path !== place.path) && !(answered ?? watch).pressed) watch.moved = true;
    place = next;
    if (arrived) loading = null;
  };
  const onDetached = (/** @type {import("playwright-core").Frame} */ detached) => {
    if (detached === frame) onGone();
  };
  const onGone = () => {
    if (closedHere?.()) return;
    watch.replaced = watch.moved = true;
  };
  const watch = {
    replaced: false,
    moved: false,
    pressed: false,
    stop() {
      page.off("request", onRequest);
      page.off("requestfailed", onFailed);
      page.off("framenavigated", onNavigated);
      page.off("framedetached", onDetached);
      page.off("close", onGone);
    },
  };
  page.on("request", onRequest);
  page.on("requestfailed", onFailed);
  page.on("framenavigated", onNavigated);
  page.on("framedetached", onDetached);
  page.on("close", onGone);
  return watch;
}

/** The drive or fill that owns each page. On globalThis for the reason session.ts keeps
 *  its sessions there: the drive and fill routes can load separate copies of this
 *  module.
 *
 *  `ended` means someone else ended it: a newer drive, or the handoff. `held` means
 *  the page kept trying to submit, so its cleanup left the block on. `frames` are
 *  the ones that may carry the block, null for the main frame.
 *
 *  @typedef {{ late: number, held: boolean }} Release
 *  @typedef {{ ended: boolean, held: boolean, frames: Set<import("playwright-core").Frame | null>, acting: Promise<unknown>, released?: Promise<Release> }} DriveRun
 *  @type {WeakMap<object, DriveRun>} */
const RUNS = (/** @type {any} */ (globalThis).__coApplyDrives ??= new WeakMap());

/** The latest run on each page, also once it no longer owns the page: `ended` then
 *  still tells it that a newer one has started.
 *
 *  @type {WeakMap<object, DriveRun>} */
const LATEST = (/** @type {any} */ (globalThis).__coApplyLatest ??= new WeakMap());

/** How many handoffs are putting each page in front of the human right now.
 *
 *  @type {WeakMap<object, number>} */
const HANDOFFS = (/** @type {any} */ (globalThis).__coApplyHandoffs ??= new WeakMap());

/** Make the caller the only drive on this page. A client that lost its stream can
 *  start a second one while the first still runs, and the first to finish would
 *  lift the block from under the other. The older one ends here: it does not act
 *  again, and its cleanup is either over before this resolves or never starts.
 *
 *  During a handoff the caller gets a run that is already ended: it would act on
 *  the page the human is about to see. Once the handoff is over, a drive is a new
 *  action by the user.
 *
 *  @param {import("playwright-core").Page} page
 *  @param {import("playwright-core").Frame | null} [frame] the frame it acts in, the
 *    main one by default
 *  @returns {Promise<DriveRun>} */
export async function takeDrive(page, frame = null) {
  if (HANDOFFS.has(page)) return { ended: true, held: false, frames: new Set(), acting: Promise.resolve() };
  const previous = RUNS.get(page);
  // The older one may leave its block on, in a frame this one never touches.
  const run = { ended: false, held: false, frames: new Set(previous?.frames).add(frame), acting: previous?.released ?? previous?.acting ?? Promise.resolve() };
  RUNS.set(page, run);
  const latest = LATEST.get(page);
  if (latest) latest.ended = true;
  LATEST.set(page, run);
  await run.acting;
  // The older one may only now have found that its block has to stay on.
  run.held = !!previous?.held;
  return run;
}

/** @param {import("playwright-core").Page} page
 *  @param {DriveRun} [run]
 *  @returns {Promise<Release>} */
async function release(page, run) {
  let late = 0;
  for (let owner = RUNS.get(page); owner && (!run || owner === run); owner = RUNS.get(page)) {
    if (!run) owner.ended = true;
    const { frames } = owner;
    const released = owner.released ??= owner.acting.then(async () => {
      const each = await Promise.all([...frames].map((frame) => releaseSubmitBlock(frame ?? page.mainFrame())));
      return { late: each.reduce((sum, one) => sum + one.late, 0), held: each.some((one) => one.held) };
    });
    const outcome = await released;
    late += outcome.late;
    owner.held = outcome.held;
    if (outcome.held) {
      // The page keeps its owner, so that a later handoff can try again.
      if (owner.released === released) owner.released = undefined;
      return { late, held: true };
    }
    if (RUNS.get(page) === owner) RUNS.delete(page);
  }
  return { late, held: false };
}

/** Take the block off the page for the human. With `run`, the drive's own cleanup:
 *  only if it still owns the page. Without, the handoff: whichever drive has the
 *  page is ended, and so is one that starts while the block comes off. Resolves
 *  once the block is off, also when another caller is already taking it off, or
 *  once the page has proved to keep submitting: then `run.held` is true.
 *
 *  @param {import("playwright-core").Page} page
 *  @param {DriveRun} [run]
 *  @returns {Promise<number>} the stops nobody has reported */
export async function endDrive(page, run) {
  return (await release(page, run)).late;
}

/** Whether an earlier fill or drive left its block on this page and the page does
 *  not answer, so that a new one would wait for it for ever. Only asks: the block
 *  has to stay on until the new one puts its own there, since a page that wakes up
 *  may submit at once.
 *
 *  @param {import("playwright-core").Page} page
 *  @returns {Promise<boolean>} */
export async function stillHeld(page) {
  const run = RUNS.get(page);
  if (!run?.held) return false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const answered = await Promise.race([
    Promise.all([...run.frames].map((frame) => (frame ?? page.mainFrame()).evaluate(() => true).catch(() => !!frame?.isDetached() || page.isClosed()))),
    new Promise((resolve) => { timer = setTimeout(resolve, MAX_SETTLE_MS, [false]); }),
  ]);
  clearTimeout(timer);
  return !answered.every(Boolean);
}

/** Hand the page to the human: end its drive, then `show` the window. No drive
 *  starts in between, nor while the window is being shown.
 *
 *  @param {import("playwright-core").Page} page
 *  @param {() => Promise<void>} show
 *  @returns {Promise<boolean>} false when the page keeps trying to submit, or cannot
 *    be read: its block stays on, and the window is not shown */
export async function handOver(page, show) {
  HANDOFFS.set(page, (HANDOFFS.get(page) ?? 0) + 1);
  try {
    if ((await release(page)).held) return false;
    await show();
    return true;
  } finally {
    const others = (HANDOFFS.get(page) ?? 1) - 1;
    if (others) HANDOFFS.set(page, others);
    else HANDOFFS.delete(page);
  }
}

/**
 * Execute one planner action on OUR session — NEVER submit.
 *
 * `actionable` is the set of refs this turn's snapshot offered; an action naming
 * any other ref is refused before the page is consulted. Never throws: a failed
 * action is reported in `detail`, and the handle is released either way.
 *
 * @param {import("playwright-core").Page} page
 * @param {import("playwright-core").Frame} frame
 * @param {DriveAction} act
 * @param {Set<string>} actionable
 * @returns {Promise<ActionOutcome>}
 */
export async function executeAction(page, frame, act, actionable) {
  let detail = "";
  let note = "";
  /** @type {ActionOutcome["refusal"]} */
  let refusal;
  /** @type {import("playwright-core").ElementHandle<SVGElement | HTMLElement> | null} */
  let handle = null;
  try {
    // Every action naming a ref is cleared before anything is done to it, not
    // just click: `fill()` on a button throws into a fallback that clicks. The
    // check and the action are bound to ONE element handle, because resolving
    // the selector again after the check lets the DOM hand the action a
    // different node than the one that was cleared. The element is re-read
    // here because the page can change between the snapshot and now, and being
    // unreadable counts as refused: an element we cannot describe is one we
    // cannot clear.
    const ref = act.ref !== undefined && actionable.has(act.ref) ? act.ref : null;
    handle = ref !== null ? await frame.$(`[data-co-ref="${ref}"]`).catch(() => null) : null;
    // The block goes on BEFORE the read, so a change on either side of the read
    // is seen: by the guard if it came first, by the block if it came after. A
    // page that cannot be blocked is not acted on, the same as one that cannot be
    // read.
    const armed = handle ? await handle.evaluate(armSubmitBlock, SUBMIT_WORDING).then(() => true, () => false) : false;
    const now = handle ? await handle.evaluate(factsOf, ref).catch(() => null) : null;
    const label = now ? snapshotLabel(now) : "";
    // The snapshot stores listedFieldLabel, which can fall through to the
    // placeholder when the raw identity is empty. Compare that same value.
    const identity = now ? listedFieldLabel(now) : "";
    const target = now && armed && !isSubmitControl(now) ? handle : null;
    const expected = act.expected;
    const drifted = !!(expected && now && (
      label !== (expected.label || "")
      || (now.group || "") !== (expected.group || "")
      || (now.question || "") !== (expected.question || "")
      || (now.option || "") !== (expected.option || "")
      || (expected.identity !== undefined && identity !== expected.identity)
    ));
    if (act.ref !== undefined && !target) {
      // Four different refusals, told apart: only one of them is the guard
      // doing its job, and a UI that calls a vanished element a submit button
      // teaches the user to distrust the message that matters.
      const named = String(act.ref).slice(0, 24);
      if (ref === null) {
        refusal = "not-offered";
        note = "not offered this turn";
        detail = `blocked ref ${named} (not offered this turn)`;
      } else if (!now) {
        refusal = "gone";
        note = "element gone";
        detail = `blocked ref ${named} (gone)`;
      } else if (!armed) {
        refusal = "unblockable";
        note = "left alone, because this page can't be blocked from submitting itself";
        detail = `blocked ref ${named} (page not blockable)`;
      } else {
        refusal = "submit-control";
        note = "refused to click a submit control (the human submits)";
        detail = `blocked submit "${label.slice(0, 40)}"`;
      }
    } else if (drifted && target) {
      // The ref still points at a node, but the question on it changed while
      // the planner was thinking. The answer was checked against the old one.
      note = "left blank";
      detail = "blocked a field whose label changed";
    } else if (act.action === "click" && target) {
      // A listed choice is checked, not clicked. check() leaves a box that is
      // already on alone. A role widget has no check(), so it is clicked only
      // when it does not already say it is on. Anything else stays a click,
      // which is how Next and Continue still move.
      const nativeChoice = now.type === "radio" || now.type === "checkbox";
      const roleChoice = now.role === "radio" || now.role === "checkbox";
      const listedOn = act.ensureChecked && roleChoice
        ? await target.evaluate((el) => el.getAttribute("aria-checked") === "true").catch(() => false)
        : false;
      if (act.ensureChecked && !nativeChoice && !roleChoice) {
        note = "left blank";
        detail = "check blocked on a control that is not a choice";
      } else if (act.ensureChecked && nativeChoice) {
        detail = `check "${label.slice(0, 40)}"`;
        await target.scrollIntoViewIfNeeded().catch(() => {});
        await Promise.all([page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {}), target.check({ timeout: 6000 })]);
      } else if (listedOn) {
        detail = `check "${label.slice(0, 40)}"`;
      } else {
        detail = `click "${label.slice(0, 40)}"`;
        await target.scrollIntoViewIfNeeded().catch(() => {});
        await Promise.all([page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {}), target.click({ timeout: 6000 })]);
      }
    } else if (act.action === "type" && target) {
      const choice = now.type === "radio" || now.type === "checkbox" || now.role === "radio" || now.role === "checkbox";
      if (choice) {
        // fill() rejects a radio, and the fallback below would click it.
        // That click selects the choice. Leave it blank instead.
        note = "left blank";
        detail = "type blocked on a choice control";
      } else {
        detail = `type into ${label.slice(0, 40) || ref}`;
        // Same explicit 6s as the click branch above, for a predictable bound
        // on this fallback's own click: session.ts sets an 8s context default
        // (`context.setDefaultTimeout(8000)`), so this was already bounded,
        // just two seconds looser than the action this loop otherwise treats
        // as its click budget.
        // The fallback inserts text instead of typing it: keyboard.type presses a real key per
        // character, so a "\n" or "\r" in the planner's text was an Enter on a focused control,
        // which is implicit form submission and bypassed the never-submit guard. insertText
        // dispatches no key events, and line breaks are flattened to spaces before it.
        await target.fill(act.text || "").catch(async () => {
          await target.click({ timeout: 6000 });
          await page.keyboard.insertText(String(act.text || "").replace(/[\r\n]+/g, " "));
        });
      }
    } else if (act.action === "select" && target) {
      detail = `select "${act.value}"`;
      await target.selectOption({ label: act.value || "" }, { timeout: 6000 }).catch(() => target.selectOption(act.value || "", { timeout: 6000 }));
    } else if (act.action === "scroll") {
      detail = "scroll";
      await page.evaluate(() => window.scrollBy(0, 700)).catch(() => {});
    } else {
      detail = `unknown action ${act.action}`;
    }
  } catch (e) {
    detail = `${act.action} failed: ${e instanceof Error ? e.message.slice(0, 50) : "err"}`;
  } finally {
    // Read on failure too: a click whose event was dropped can still time out.
    const stopped = handle && !refusal ? await handle.evaluate(stoppedSubmits, act.action === "click" ? 200 : 0).catch(() => 0) : 0;
    if (stopped > 0) {
      refusal = "submit-control";
      note = "stopped the page from submitting the form (the human submits)";
    }
    await handle?.dispose().catch(() => {});
  }
  return { detail, note, refusal };
}
