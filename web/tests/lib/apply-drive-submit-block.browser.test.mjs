// The drive's executor against real forms in Chrome: no click of ours may submit
// the application, and afterwards the human still can. apply-drive.test.mjs pins
// the same rules on a fake page; what only a browser shows is the order of a
// click, its handlers and its default action, and Playwright's wait for a control
// that is disabled or covered.
//
// Run: APPLY_DRIVE_BLOCK_TEST_URL=http://127.0.0.1:3000 node --test this-file.mjs
// The fixture page is served by a route on that origin. Nothing leaves it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";
import { executeAction, factsOf, releaseSubmitBlock, takeLateStops } from "../../src/lib/apply/drive-action.mjs";

const url = process.env.APPLY_DRIVE_BLOCK_TEST_URL;

const FORM = `<!doctype html><title>Fictional application</title>
  <form method="post" action="/__fixture-submit">
    <label for="name">Full name</label><input id="name" name="name">
    <label><input id="remote" type="checkbox" name="remote"> Remote</label>
    <button id="pager" type="button">Next</button>
  </form>
  <script>
    const pager = document.getElementById("pager");
    const form = document.forms[0];
    const becomeSubmit = () => { pager.type = "submit"; pager.textContent = "Submit application"; pager.disabled = false; };
  </script>`;

// [name, page script, page script run on a timer once the guard has read the control, is the stop reported]
const CASES = [
  ["a disabled pager becomes the submit button while the click waits for it", "pager.disabled = true;", "becomeSubmit()", true],
  ["a covered pager becomes the submit button before the overlay lifts", `const o = document.createElement("div"); o.style = "position:fixed;inset:0"; document.body.append(o);`, `becomeSubmit(); document.querySelector("div").remove()`, true],
  ["a waiting pager becomes a button that sends the form with fetch", "pager.disabled = true;", `pager.textContent = "Submit application"; pager.onclick = () => fetch("/__fixture-submit", { method: "POST" }); pager.disabled = false`, true],
  ["the pager's own handler turns it into the submit button", "pager.onclick = becomeSubmit;", "", true],
  ["the pager's handler does that in a microtask, as React does", "pager.onclick = () => queueMicrotask(becomeSubmit);", "", true],
  ["the pager's handler calls requestSubmit()", "pager.onclick = () => form.requestSubmit();", "", true],
  ["the pager's handler calls submit()", "pager.onclick = () => form.submit();", "", true],
  // Still stopped, but after the step was reported: takeLateStops has it.
  ["the pager's handler validates first and submits later", "pager.onclick = () => setTimeout(() => form.requestSubmit(), 1200);", "", false],
  ["the pager clicks a submit button inside a shadow root", `const host = document.createElement("div"); document.body.append(host); const root = host.attachShadow({ mode: "open" });
    root.innerHTML = '<form method="post" action="/__fixture-submit"><button>Send</button></form>'; pager.onclick = () => root.querySelector("button").click();`, "", true],
];

test("the drive never submits, and the human still can", { skip: liveServerSkip("APPLY_DRIVE_BLOCK_TEST_URL"), timeout: 120_000, concurrency: 4 }, async (t) => {
  // Each case has its own page, so they run side by side.
  const cases = [];
  const origin = new URL(url).origin;
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  async function open(script) {
    const page = await browser.newPage();
    const seen = { posts: 0 };
    await page.route("**/__fixture**", (route) => {
      if (route.request().method() === "POST") seen.posts++;
      return route.fulfill({ contentType: "text/html", body: route.request().method() === "POST" ? "received" : `${FORM}<script>${script}</script>` });
    });
    await page.goto(`${origin}/__fixture`);
    const act = async (id, action, afterRead = "") => {
      await page.evaluate((x) => document.getElementById(x).setAttribute("data-co-ref", x), id);
      const frame = page.mainFrame();
      const watched = {
        $: async (selector) => {
          const handle = await frame.$(selector);
          const evaluate = handle.evaluate.bind(handle);
          handle.evaluate = async (fn, arg) => {
            const value = await evaluate(fn, arg);
            // A script tag, not eval, so it sees the page's own bindings.
            if (fn === factsOf && afterRead) await page.evaluate((code) => { setTimeout(() => { const s = document.createElement("script"); s.textContent = code; document.body.append(s); }, 300); }, afterRead);
            return value;
          };
          return handle;
        },
      };
      return executeAction(page, watched, { ref: id, ...action }, new Set([id]));
    };
    return { page, seen, act };
  }

  for (const [name, script, afterRead, reported] of CASES) {
    cases.push(t.test(name, async () => {
      const { page, seen, act } = await open(script);
      const outcome = await act("pager", { action: "click" }, afterRead);
      await page.waitForTimeout(reported ? 400 : 1500);
      assert.equal(seen.posts, 0, "nothing was submitted");
      assert.equal(outcome.refusal, reported ? "submit-control" : undefined, outcome.detail);
      assert.equal(await takeLateStops(page.mainFrame()), reported ? 0 : 1);
      await page.close();
    }));
  }

  cases.push(t.test("a submit that comes a second after the drive's last click is stopped too", async () => {
    const { page, seen, act } = await open("pager.onclick = () => setTimeout(() => form.requestSubmit(), 1200);");
    await act("pager", { action: "click" });
    await releaseSubmitBlock(page.mainFrame());
    await page.waitForTimeout(400);
    assert.equal(seen.posts, 0);
    await page.close();
  }));

  cases.push(t.test("the settling time starts when a slow click is over, not when it began", async () => {
    const { page, seen, act } = await open("pager.disabled = true; pager.onclick = () => setTimeout(() => form.requestSubmit(), 1500);");
    // Timed from the guard's read, so the wait falls inside the action.
    await act("pager", { action: "click" }, "setTimeout(() => { pager.disabled = false; }, 2200)");
    await releaseSubmitBlock(page.mainFrame());
    await page.waitForTimeout(2000);
    assert.equal(seen.posts, 0);
    await page.close();
  }));

  cases.push(t.test("a submit the page kept during one action is stopped during the next", async () => {
    const { page, seen, act } = await open("pager.onclick = () => { if (window.kept) window.kept.call(form); else window.kept = HTMLFormElement.prototype.submit; };");
    await act("pager", { action: "click" });
    assert.equal((await act("pager", { action: "click" })).refusal, "submit-control");
    assert.equal(seen.posts, 0);
    await page.close();
  }));

  for (const [how, script] of [
    ["drops its title when the pointer arrives", `pager.title = "Go on"; pager.onmouseover = () => pager.removeAttribute("title");`],
    ["changes its label under the pointer", `pager.onmousedown = () => { pager.textContent = "Loading"; };`],
  ]) {
    cases.push(t.test(`a pager that ${how} is still clicked`, async () => {
      const { page, act } = await open(`${script} pager.onclick = () => { document.title = "Step 2"; };`);
      assert.equal((await act("pager", { action: "click" })).refusal, undefined);
      assert.equal(await page.title(), "Step 2");
      await page.close();
    }));
  }

  cases.push(t.test("a page that cannot be blocked is not clicked, and the human can still submit", async () => {
    const { page, seen, act } = await open(`Object.freeze(HTMLFormElement.prototype); pager.onclick = () => form.submit();`);
    assert.equal((await act("pager", { action: "click" })).refusal, "unblockable");
    assert.equal(seen.posts, 0);
    await releaseSubmitBlock(page.mainFrame());
    await Promise.all([page.waitForResponse("**/__fixture-submit"), page.click("#pager")]);
    assert.equal(seen.posts, 1);
    await page.close();
  }));

  cases.push(t.test("filling and moving to the next step still work", async () => {
    const { page, seen, act } = await open(`pager.onclick = () => { document.title = "Step 2"; };`);
    assert.equal((await act("name", { action: "type", text: "Jane Doe" })).refusal, undefined);
    assert.equal((await act("remote", { action: "click", ensureChecked: true })).refusal, undefined);
    assert.equal((await act("pager", { action: "click" })).refusal, undefined);
    assert.equal(await page.inputValue("#name"), "Jane Doe");
    assert.equal(await page.isChecked("#remote"), true);
    assert.equal(await page.title(), "Step 2");
    assert.equal(seen.posts, 0);
    await page.close();
  }));

  for (const [how, submit] of [
    ["the submit button", (page) => page.click("#pager")],
    ["form.submit()", (page) => page.evaluate(() => document.forms[0].submit())],
    ["form.requestSubmit()", (page) => page.evaluate(() => document.forms[0].requestSubmit())],
    ["a wrapper the page kept from during the drive", (page) => page.evaluate(() => window.kept.call(document.forms[0]))],
  ]) {
    cases.push(t.test(`after the release the human submits through ${how}`, async () => {
      const { page, seen, act } = await open("pager.onclick = becomeSubmit;");
      await act("pager", { action: "click" });
      await page.evaluate(() => { window.kept = HTMLFormElement.prototype.submit; });
      assert.equal(seen.posts, 0);
      await releaseSubmitBlock(page.mainFrame(), 0);
      await Promise.all([page.waitForResponse("**/__fixture-submit"), submit(page)]);
      assert.equal(seen.posts, 1);
      await page.close();
    }));
  }
  await Promise.all(cases);
});
