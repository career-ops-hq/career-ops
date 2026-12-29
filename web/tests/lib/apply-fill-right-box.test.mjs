// A page can hand its boxes to other questions while it is being filled: it draws a list
// again in another order, or moves on to its next step. An answer must not go into a box
// that asks something else by then, and one whose box changed hands is named.
// apply-fill-keeps-boxes.test.mjs covers a page that changed before the fill.
//
// Every request is answered by the test. No application or candidate data leaves it.
//
// Run from web/: node --experimental-strip-types --test tests/lib/apply-fill-right-box.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { toolRequired } from "../../../tests/required-tools.mjs";
import "../helpers/web-ts-alias-loader.mjs";

const root = mkdtempSync(join(tmpdir(), "apply-right-box-"));
process.env.CAREER_OPS_ROOT = root;
delete process.env.CAREER_OPS_PROFILE;

const { extractForm } = await import("../../src/lib/apply/extract.ts");
const { restoreAgentTags } = await import("../../src/lib/apply/agent-interpret.ts");
const { fillSession } = await import("../../src/lib/apply/session.ts");
const { showPrefilledBanner } = await import("../../src/lib/apply/prefilled-banner.mjs");
const { handoffDecision } = await import("../../src/lib/apply/handoff-gate.mjs");
const { POST } = await import("../../src/app/api/apply/fill/route.ts");

const box = (label, { type = "text", name = label.replace(/\W+/g, "_").toLowerCase(), more = "" } = {}) =>
  `<div class="field"><label for="${label}">${label}</label> <input id="${label}" type="${type}" ${name ? `name="${name}"` : ""} ${more}></div>`;
/** In the page: what each question holds, by its words at that moment, and `swap`, which
 *  makes two boxes change places as a list that is drawn again does: the elements stay. */
const HELPERS = `<script>
  const boxes = () => [...document.querySelectorAll(".field")].map((field) => [field.querySelector("label"), field.querySelector("input, select")]);
  const read = () => Object.fromEntries(boxes().filter(([label]) => label).map(([label, input]) => [label.textContent, input.files?.length ?? input.value]));
  const swap = (a, b) => {
    const [x, y] = [a, b].map((words) => boxes().find(([label]) => label.textContent === words));
    [x[0].textContent, y[0].textContent] = [y[0].textContent, x[0].textContent];
    [x[1].name, y[1].name] = [y[1].name, x[1].name];
    if (x[1].type !== "file") [x[1].value, y[1].value] = [y[1].value, x[1].value];
  };
  const once = (event, at, then) => document.addEventListener(event, function act({ target }) {
    if (target.id !== at) return;
    document.removeEventListener(event, act);
    then();
  });
</script>`;
const ANSWERS = { "First name": "Jane", "Last name": "Doe", Email: "jane@example.test", Phone: "5550100", City: "Springfield", "City of birth": "Oslo", Website: "jane.example.test", Country: "Norway", Town: "Oslo", Remote: "Yes", "* Remote": "Yes", "Required Remote": "Yes", "Remote Select...": "Yes", "About you 0/500": "Hello", "City *": "Springfield" };

test("an answer only goes into a box that still asks its question", { concurrency: 6, timeout: 120_000 }, async (t) => {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (toolRequired("browser")) throw err;
    t.skip(`system Chrome did not launch (${reason})`);
    return;
  }
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const pdf = join(root, "jane-doe.pdf");
  writeFileSync(pdf, "%PDF-1.4\nfictional fixture\n");

  /** Fills a form, read by the page reader or (`ai`) in the words the AI's reader goes by.
   *  `between` runs in the page after the read. */
  async function fill(body, { ai = false, cv = false, between = "" } = {}) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    // As in apply-fill-keeps-boxes.test.mjs: skips the quiet time after a fill.
    await page.addInitScript(() => {
      const now = Date.now;
      let reads = 0;
      Date.now = () => now() + 4000 * reads++;
    });
    await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Fictional application</title><form>${HELPERS}${body}</form>` }));
    await page.goto("https://jobs.example.test/form");
    const frame = page.mainFrame();
    const session = { id: crypto.randomUUID(), frame, page, context, title: "", url: page.url() };
    let fields;
    if (ai) {
      session.agentAsked = await restoreAgentTags(frame, []);
      const lists = await page.evaluate(() => [...document.querySelectorAll("[role=combobox]")].map((el) => el.getAttribute("data-co-agent")));
      fields = session.agentAsked.map(({ id, type, label }) => ({ id, type: lists.includes(id) ? "select" : type, combobox: lists.includes(id), label: label.trim(), required: false }));
    } else {
      const form = await extractForm(frame);
      ({ fields } = form);
      session.asked = form.asked;
    }
    globalThis.__coApplySessions.set(session.id, session);
    await page.evaluate(between);
    try {
      const answers = Object.fromEntries(fields.filter((f) => ANSWERS[f.label]).map((f) => [f.id, ANSWERS[f.label]]));
      let result;
      if (cv) result = await fillSession(session.id, answers, fields, pdf);
      else {
        const response = await POST(new Request("http://fixture.invalid/api/apply/fill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: session.id, answers, fields, handoff: true }),
        }));
        result = await response.json();
        assert.equal(result.error, undefined);
      }
      return {
        has: await page.evaluate("read()"),
        picks: await page.evaluate("typeof picks === \"undefined\" ? [] : picks"),
        ticked: await page.evaluate(() => [...document.querySelectorAll(":checked[type=checkbox]")].map((el) => el.id)),
        named: result.issues.find((issue) => issue.code === "box-changed")?.message.split(": ").at(-1) ?? "",
        left: result.steps.filter((step) => !step.ok).map((step) => step.label),
        ready: showPrefilledBanner("done", result.issues),
        issues: result.issues,
        opens: cv ? handoffDecision({ fields, answers, cvAttached: true, steps: result.steps, issues: result.issues }).handoff : result.handedOff,
      };
    } finally {
      globalThis.__coApplySessions.delete(session.id);
      await context.close();
    }
  }

  const cases = [];
  const add = (name, fn) => cases.push(t.test(name, fn));
  const PLACES = ["Email", "City", "Website"].map((label) => box(label)).join("");

  for (const ai of [false, true]) {
    const by = ai ? " (read by the AI)" : "";

    add(`two boxes change places after the first answer${by}`, async () => {
      const form = await fill(`${PLACES}<script>once("input", "Email", () => swap("City", "Website"))</script>`, { ai });
      assert.deepEqual(form.has, { Email: "jane@example.test", City: "", Website: "" });
      assert.deepEqual(form.left, ["City", "Website"]);
      assert.equal(form.named, "City, Website.");
      assert.equal(form.ready, false);
    });

    add(`two boxes change places when one gets the focus${by}`, async () => {
      const form = await fill(`${PLACES}<script>once("focusin", "Website", () => swap("City", "Website"))</script>`, { ai });
      // The first answer moved along with its question.
      assert.deepEqual(form.has, { Email: "jane@example.test", City: "Springfield", Website: "" });
      assert.deepEqual(form.left, ["Website"]);
      assert.equal(form.named, "City, Website.");
      assert.equal(form.ready, false);
    });

    add(`two boxes change places after the last answer${by}`, async () => {
      const form = await fill(`${PLACES}<script>once("input", "Website", () => setTimeout(() => swap("City", "Website")))</script>`, { ai });
      assert.deepEqual(form.has, { Email: "jane@example.test", City: "Springfield", Website: "jane.example.test" });
      assert.equal(form.named, "City, Website.");
      assert.equal(form.ready, false);
    });

    add(`the page moves on and uses its boxes for the next questions${by}`, async () => {
      const next = { "First name": "Manager name", "Last name": "Manager phone", Email: "Desired title", Phone: "Languages" };
      const form = await fill(`${Object.keys(next).map((label) => box(label)).join("")}<script>once("input", "Email", () => {
        for (const [label, input] of boxes()) { label.textContent = ${JSON.stringify(next)}[label.textContent]; input.value = ""; }
      })</script>`, { ai });
      assert.deepEqual(form.has, { "Manager name": "", "Manager phone": "", "Desired title": "", Languages: "" });
      assert.deepEqual(form.left, ["Phone"]);
      assert.equal(form.named, "First name, Last name, Email, Phone.");
      assert.equal(form.ready, false);
    });

    add(`an ordinary form, and labels that the answers change${by}`, async () => {
      const form = await fill(`${["Email", "City *", "About you 0/500", "Town"].map((label) => box(label)).join("")}<script>
        const says = (at, words) => once("input", at, () => { document.querySelector('[for="' + at + '"]').textContent = words; });
        says("City *", "City"); says("About you 0/500", "About you 5/500"); says("Town", "Town Please choose one from the list");
      </script>`, { ai });
      assert.deepEqual(form.has, { Email: "jane@example.test", City: "Springfield", "About you 5/500": "Hello", "Town Please choose one from the list": "Oslo" });
      assert.deepEqual([form.left, form.issues], [[], []]);
      assert.equal(form.ready, true);
    });
  }

  add("two checkboxes change places when one gets the focus", async () => {
    const tick = (label) => box(label, { type: "checkbox" });
    const form = await fill(`${tick("Remote")}${tick("Relocate")}<script>once("focusin", "Remote", () => swap("Remote", "Relocate"))</script>`);
    assert.deepEqual(form.ticked, []);
    assert.equal(form.named, "Remote.");
    assert.equal(form.ready, false);
  });

  add("two boxes with nearly the same words change places, and their names stay behind", async () => {
    const form = await fill(`${["Email", "City", "City of birth"].map((label, i) => box(label, { name: `answers[${i}]` })).join("")}<script>
      once("input", "Email", () => { swap("City", "City of birth"); boxes().forEach(([, input], i) => { input.name = "answers[" + i + "]"; }); });
    </script>`);
    assert.deepEqual(form.has, { Email: "jane@example.test", City: "", "City of birth": "" });
    assert.equal(form.named, "City, City of birth.");
    assert.equal(form.ready, false);
  });

  add("a box that shows a prefix once it has the focus", async () => {
    const form = await fill(`${box("Phone")}<script>once("focusin", "Phone", () => { document.querySelector("#Phone").value = "+1 "; })</script>`);
    assert.deepEqual(form.has, { Phone: "5550100" });
    assert.deepEqual([form.left, form.issues], [[], []]);
  });

  add("an answer that adds a follow-up question to its block", async () => {
    const form = await fill(`<div class="field"><h4 class="title">Country</h4><select name="country"><option></option><option>Norway</option></select></div>${box("Email")}<script>
      document.querySelector("select").addEventListener("change", ({ target }) => target.insertAdjacentHTML("afterend", '<input name="more">'));
    </script>`);
    assert.deepEqual([form.left, form.issues], [[], []]);
    assert.equal(form.ready, true);
  });

  add("a search list inside its label, which also says how it works and what was picked", async () => {
    const form = await fill(`${box("Email")}<label class="field">Country <div class="select__control"><span id="tip"></span><div id="shows">Select...</div><div><input id="Country" role="combobox"></div></div></label>
      <div class="select__menu"><div class="select__option">Norway, Europe</div></div><script>
        const says = (id, words) => { document.getElementById(id).textContent = words; };
        once("focusin", "Country", () => says("tip", "Select is focused, type to refine list"));
        once("input", "Country", () => says("shows", ""));
        document.querySelector(".select__option").addEventListener("click", () => {
          document.querySelector("#Country").value = "";
          says("tip", "option Norway, Europe, selected.");
          says("shows", "Norway, Europe");
          document.querySelector("#shows").className = "select__single-value";
        });
      </script>`);
    assert.deepEqual([form.left, form.issues], [[], []]);
  });

  add("a search list that asks something else once it is opened", async () => {
    const list = `<div class="field"><label for="Country">Country</label><div class="select__control"><input id="Country" role="combobox"></div></div>
      <div class="select__menu"><div class="select__option">Norway</div></div>`;
    const form = await fill(`${box("Email")}${list}<script>once("click", "Country", () => { document.querySelector("[for=Country]").textContent = "Country of birth"; })</script>`);
    assert.deepEqual(form.has, { Email: "jane@example.test", "Country of birth": "" });
    assert.deepEqual(form.left, ["Country"]);
    assert.equal(form.named, "Country.");
  });

  // The label holds the menu and the pick of its list too.
  const CONTROL = `<div class="select__control"><div class="shows">Select...</div><input role="combobox"></div>`;
  const MENU = `<div class="select__menu"></div>`;
  const WIDGET = `<script>
    const picks = [];
    for (const field of document.querySelectorAll(".list")) {
      const [input, menu, shows, words] = ["[role=combobox]", ".select__menu", ".shows", ".words"].map((what) => field.querySelector(what));
      input.addEventListener("click", () => {
        menu.innerHTML = '<div class="select__option">Yes</div><div class="select__option">No</div>';
        window.opened?.(words);
      });
      menu.addEventListener("click", ({ target }) => {
        picks.push(target.textContent);
        menu.innerHTML = "";
        input.value = shows ? "" : target.textContent;
        if (shows) Object.assign(shows, { textContent: target.textContent, className: "select__single-value" });
        window.picked?.(words);
      });
    }
  </script>`;
  for (const [name, list, ai] of [
    ["inside its label", `<label class="field list"><span class="words">Remote</span> ${CONTROL}${MENU}</label>`, false],
    ["inside its label (read by the AI)", `<label class="field list"><span class="words">Remote</span> ${CONTROL}${MENU}</label>`, true],
    ["inside its label, with the default class names", `<label class="field list"><span class="words">Remote</span> ${CONTROL.replace("select__control", " css-1x2y3z-control")}${MENU}</label>`, false],
  ]) add(`a search list ${name}`, async () => {
    const asks = (when) => `<script>window.${when} = (words) => { words.textContent = "Remote work: do you object?"; };</script>`;
    const [same, opened, picked] = await Promise.all(["", asks("opened"), asks("picked")].map((more) => fill(`${list}${box("Email")}${WIDGET}${more}`, { ai })));
    assert.deepEqual([same.left, same.named, same.picks], [[], "", ["Yes"]]);
    assert.deepEqual([opened.named, opened.picks, opened.ready], ["Remote Select....", [], false]);
    assert.deepEqual([picked.named, picked.ready], ["Remote Select....", false]);
  });

  const asPlaceholder = (more) => `<label class="field list">${more}<div class="select__control"><div class="shows">Remote</div><input role="combobox"></div>${MENU}</label>${WIDGET}`;
  add("a search list that shows its question as its placeholder", async () => {
    for (const star of ["", "* "]) {
      const form = await fill(asPlaceholder(star));
      assert.deepEqual(form.picks, ["Yes"], star);
    }
    // The page uses the list for another question before the fill.
    const between = `document.querySelector(".shows").textContent = "Do you object?"`;
    await Promise.all(["* ", "Required "].flatMap((more) => [false, true].map(async (ai) => {
      const form = await fill(asPlaceholder(more), { ai, between });
      assert.deepEqual([form.picks, form.ready], [[], false], `${more}${ai}`);
    })));
  });

  add("an upload that asks for another document after the first one", async () => {
    const form = await fill(`${box("Resume", { type: "file" })}${box("CV", { type: "file" })}<script>
      once("change", "Resume", () => { document.querySelector("[for=CV]").textContent = "Cover letter"; });
    </script>`, { cv: true });
    assert.deepEqual(form.has, { Resume: 1, "Cover letter": 0 });
    assert.equal(form.named, "CV.");
    assert.equal(form.opens, true);
  });

  add("an upload whose label becomes the name of the file", async () => {
    const form = await fill(`${box("Resume", { type: "file" })}${box("Email")}<script>
      once("change", "Resume", () => { document.querySelector("[for=Resume]").textContent = "jane-doe.pdf 1 KB"; });
    </script>`, { cv: true });
    assert.deepEqual(form.has, { "jane-doe.pdf 1 KB": 1, Email: "jane@example.test" });
    assert.deepEqual(form.issues, []);
  });

  add("a part of the form that closes once it is complete", async () => {
    const form = await fill(`<div id="part">${box("City")}</div>${box("Email")}<script>
      once("focusin", "Email", () => { document.querySelector("#part").hidden = true; });
    </script>`);
    assert.deepEqual(form.has, { City: "Springfield", Email: "jane@example.test" });
    assert.deepEqual(form.issues, []);
  });

  await Promise.all(cases);
});
