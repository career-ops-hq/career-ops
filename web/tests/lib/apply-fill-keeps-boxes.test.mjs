// An answer belongs to the question the person was shown. Two readers give those questions
// their ids: the page reader, and the AI for a form the page reader cannot make sense of.
// When a later read handed the ids out by position again, answers went into other
// questions' boxes and were reported as filled.
//
// Every request is answered by the test. No application or candidate data leaves it.
//
// Run from web/: node --experimental-strip-types --test tests/lib/apply-fill-keeps-boxes.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright-core";
import { toolRequired } from "../../../tests/required-tools.mjs";
import "../helpers/web-ts-alias-loader.mjs";

const root = mkdtempSync(join(tmpdir(), "apply-boxes-"));
process.env.CAREER_OPS_ROOT = root;
delete process.env.CAREER_OPS_PROFILE;

// A stand-in for the user's CLI: it leaves out the search box and names every other
// control by its aria-label, its placeholder or the text around it. It lists
// the options of a question last one first. No model runs.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "claude"), `#!${process.execPath}
const { controls } = JSON.parse(process.argv.join("\\n").split("\\n").find((line) => line.startsWith('{"title"')));
console.log(JSON.stringify(controls.map((c) => ({ n: c.n, skip: /search/i.test(c.placeholder || ""), label: c.aria || c.placeholder || (c.options ? c.name : c.context), type: c.type === "select-one" ? "select" : c.type, options: c.options?.reverse() }))));
`, { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const { setHostResolver } = await import("../../../liveness-browser.mjs");
const { openSession, closeSession, finalizeDrivenSession, getSession } = await import("../../src/lib/apply/session.ts");
const { POST } = await import("../../src/app/api/apply/fill/route.ts");

const text = (name, label) => `<p><input name="${name}" aria-label="${label}"></p>`;
const SEARCH = `<p><input name="search" placeholder="Search jobs"></p>`;
const NAME = text("name", "Full name");
const CITY = text("city", "City");
const SHIFT = `<p>${["Day", "Night"].map((v) => `<label><input type="radio" name="shift" value="${v}">${v}</label>`).join("")}</p>`;
/** Asks one more question, above the others, once this one is answered with Yes. */
const TRAVEL = `<p><select name="travel" aria-label="Travel"><option>No</option><option>Yes</option></select></p><p id="more"></p>
  <script>document.forms[0].travel.onchange = () => { more.innerHTML ||= '<input name="far" aria-label="How far">'; };</script>`;
const ANSWERS = { "Full name": "Jane Doe", City: "Springfield" };

describe("a fill puts each answer in the box it was given for", () => {
  let browser;
  let unavailable = "";
  let restore;
  let html = "";
  before(async () => {
    restore = setHostResolver(async () => ["93.184.216.34"]);
    try {
      browser = await chromium.launch({ channel: "chrome", headless: true });
    } catch (err) {
      if (toolRequired("browser")) throw err;
      unavailable = err instanceof Error ? err.message : String(err);
      return;
    }
    globalThis.__coHeadedBrowser = {
      isConnected: () => true,
      close: async () => {},
      newContext: async (options) => {
        const context = await browser.newContext(options);
        const newPage = context.newPage.bind(context);
        context.newPage = async () => {
          const page = await newPage();
          await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<title>Fictional role</title><form>${html}</form>` }));
          return page;
        };
        return context;
      },
    };
  });
  after(async () => {
    restore?.();
    clearTimeout(globalThis.__coIdleTimer);
    globalThis.__coIdleTimer = undefined;
    globalThis.__coHeadedBrowser = undefined;
    await browser?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const open = async (t, form, { ai = false } = {}) => {
    html = form;
    const opened = await openSession("https://jobs.example.test/form", ai ? "claude" : undefined, ai);
    assert.ok(opened.id, JSON.stringify(opened).slice(0, 300));
    t.after(() => closeSession(opened.id));
    const { page } = getSession(opened.id);
    const fillById = async (answers, fields = opened.fields) => {
      const res = await POST(new Request("http://fixture.invalid/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: opened.id, fields, answers, handoff: true }),
      }));
      return res.json();
    };
    const fill = (byLabel, fields = opened.fields) => fillById(Object.fromEntries(fields.filter((f) => f.label in byLabel).map((f) => [f.id, byLabel[f.label]])), fields);
    const values = () => page.evaluate(() => Object.fromEntries(new FormData(document.forms[0])));
    return { ...opened, page, fill, fillById, values };
  };
  const browserTest = (name, fn) => test(name, async (t) => (unavailable ? t.skip(`system Chrome did not launch (${unavailable})`) : fn(t)));

  const unread = (result) => result.issues.find((i) => i.code === "fill-unverified")?.message ?? "";

  browserTest("a form the AI read, also after a reload", async (t) => {
    const s = await open(t, SEARCH + NAME + CITY + SHIFT, { ai: true });
    assert.ok(s.issues.some((i) => i.code === "ai-interpreted"));
    const want = { search: "", name: "Jane Doe", city: "Springfield", shift: "Night" };
    for (const reloaded of [false, true]) {
      if (reloaded) await s.page.reload();
      const result = await s.fill({ ...ANSWERS, shift: "Night" });
      assert.deepEqual(await s.values(), want, `reloaded: ${reloaded}`);
      assert.deepEqual(result.issues, []);
      assert.equal(result.handedOff, true);
    }
  });

  browserTest("a form with one more question on top after a reload", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, NAME + CITY, { ai });
      html = text("employer", "Current employer") + NAME + CITY;
      await s.page.reload();
      const result = await s.fill(ANSWERS);
      assert.deepEqual(await s.values(), { employer: "", name: "Jane Doe", city: "Springfield" }, `ai: ${ai}`);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("a page that uses the same boxes for its next questions", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, NAME + CITY, { ai });
      await s.page.evaluate(() => {
        [["employer", "Current employer"], ["title", "Job title"]].forEach(([name, label], i) => {
          document.forms[0].elements[i].name = name;
          document.forms[0].elements[i].setAttribute("aria-label", label);
        });
      });
      const result = await s.fill(ANSWERS);
      assert.deepEqual(await s.values(), { employer: "", title: "" }, `ai: ${ai}`);
      assert.deepEqual(result.steps.map((step) => step.ok), [false, false]);
      assert.match(unread(result), /Full name, City/);
    }
  });

  browserTest("the same question asked twice, and then once", async (t) => {
    const s = await open(t, NAME + text("ref", "Full name") + CITY);
    const [mine, ref, city] = s.fields.map((f) => f.id);
    const answers = { [mine]: "Jane Doe", [ref]: "Ann Smith", [city]: "Springfield" };
    await s.fillById(answers);
    assert.deepEqual(await s.values(), { name: "Jane Doe", ref: "Ann Smith", city: "Springfield" });
    html = text("ref", "Full name") + CITY;
    await s.page.reload();
    await s.fillById(answers);
    assert.deepEqual(await s.values(), { ref: "Ann Smith", city: "Springfield" });
    // Another one takes its place. It was never answered.
    html = text("agent", "Full name") + CITY;
    await s.page.reload();
    const result = await s.fillById(answers);
    assert.deepEqual(await s.values(), { agent: "", city: "Springfield" });
    assert.match(unread(result), /Full name/);
  });

  browserTest("a label that gained an error message or counts what was typed", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, NAME + '<div><label for="city">City</label> <input id="city"></div><div><label for="about">About you (0/500)</label> <input id="about"></div>', { ai });
      const [name, city, about] = s.fields.map((f) => f.id);
      await s.fillById({ [name]: "Jane Doe" });
      await s.page.evaluate(() => {
        document.querySelector("[for=city]").innerHTML += " <b>Please enter a city</b>";
        document.querySelector("[for=about]").textContent = "About you (5/500)";
      });
      const result = await s.fillById({ [name]: "Jane Doe", [city]: "Springfield", [about]: "Hello" });
      assert.deepEqual(await s.page.evaluate(() => [...document.querySelectorAll("input")].map((el) => el.value)), ["Jane Doe", "Springfield", "Hello"], `ai: ${ai}`);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("a new question with the same words, while the first one shows an error", async (t) => {
    const why = (own, error = "") => `<div><label>Please explain${error} <input ${own}></label></div>`;
    const error = " <b>This is required</b>";
    const inputs = (s) => s.page.evaluate(() => [...document.querySelectorAll("input")].map((el) => el.value));
    for (const own of ['name="why"', 'name="why[]"', ""]) {
      const s = await open(t, NAME + why(own) + '<div id="more"></div>' + CITY);
      const [name, first, city] = s.fields.map((f) => f.id);
      const answers = { [name]: "Jane Doe", [first]: "I moved", [city]: "Springfield" };
      await s.fillById({ [name]: "Jane Doe" });
      const other = own.replace('"why"', '"other"');
      await s.page.evaluate(([error, more]) => {
        document.querySelector("label input").insertAdjacentHTML("beforebegin", error);
        document.querySelector("#more").innerHTML = more;
      }, [error, why(other)]);
      const result = await s.fillById(answers);
      assert.deepEqual(await inputs(s), ["Jane Doe", "I moved", "", "Springfield"], own);
      assert.deepEqual(result.issues, []);
      if (own !== 'name="why"') continue;
      // After a reload it could be either question, so neither gets the answer.
      html = NAME + why(own, error) + why(other) + CITY;
      await s.page.reload();
      const reloaded = await s.fillById(answers);
      assert.deepEqual(await inputs(s), ["Jane Doe", "", "", "Springfield"]);
      assert.match(unread(reloaded), /Please explain/);
    }
  });

  browserTest("a second upload with the same words, once the first one shows its file", async (t) => {
    const upload = '<p><label><span>Attach</span><input type="file" name="file"></label></p>';
    const s = await open(t, NAME + upload + '<div id="more"></div>');
    const { id } = s.fields.find((f) => f.type === "file");
    await s.page.evaluate((more) => {
      document.querySelector("span").textContent = "jane-doe.pdf";
      document.querySelector("#more").innerHTML = more;
    }, upload);
    await s.fill({ "Full name": "Jane Doe" });
    const tags = await s.page.locator("[type=file]").evaluateAll((els) => els.map((el) => el.getAttribute("data-co-field")));
    assert.equal(tags[0], id);
    assert.notEqual(tags[1], id);
  });

  browserTest("a form the AI read whose options have an aria-label", async (t) => {
    const visa = (label) => `<p>${["Yes", "No"].map((v) => `<input type="radio" name="visa" value="v${v}" aria-label="${label || v}">`).join("")}</p>`;
    // The second one names the question on every option, so only the value tells them apart.
    for (const [label, answer] of [["", "No"], ["Visa needed", "vNo"]]) {
      const s = await open(t, NAME + visa(label), { ai: true });
      const [name, field] = s.fields.map((f) => f.id);
      const result = await s.fillById({ [name]: "Jane Doe", [field]: answer });
      assert.equal((await s.values()).visa, "vNo", label);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("an ordinary form that a first fill gave one more question", async (t) => {
    const s = await open(t, TRAVEL + NAME + CITY);
    const want = { travel: "Yes", far: "", name: "Jane Doe", city: "Springfield" };
    await s.fill({ Travel: "Yes", "Full name": "Jane Doe" });
    const result = await s.fill({ Travel: "Yes", ...ANSWERS });
    assert.deepEqual(await s.values(), want);
    assert.deepEqual(result.issues, []);
    // The AI fill reads the form again when it ends. The page still holds the first fields.
    await finalizeDrivenSession(s.id);
    await s.fill({ Travel: "Yes", ...ANSWERS });
    assert.deepEqual(await s.values(), want);
  });

  browserTest("an ordinary form that was reloaded, or drew a box again", async (t) => {
    const s = await open(t, NAME + CITY);
    const want = { name: "Jane Doe", city: "Springfield" };
    await s.fill(ANSWERS);
    await s.page.reload();
    await s.fill(ANSWERS);
    assert.deepEqual(await s.values(), want);
    await s.page.evaluate(() => { document.forms[0].city.outerHTML = '<input name="city" aria-label="City">'; });
    const result = await s.fill(ANSWERS);
    assert.deepEqual(await s.values(), want);
    assert.deepEqual(result.issues, []);
  });

  browserTest("an upload whose label became the name of the file", async (t) => {
    const s = await open(t, NAME + CITY + '<p><label><span id="shown">Resume</span><input type="file" name="resume"></label></p>');
    const { id } = s.fields.find((f) => f.type === "file");
    await s.page.evaluate(() => { document.getElementById("shown").textContent = "jane-doe.pdf"; });
    await s.fill(ANSWERS);
    assert.equal(await s.page.locator("[type=file]").getAttribute("data-co-field"), id);
  });

  browserTest("a form the AI read whose text and ids change by themselves", async (t) => {
    const box = (label, n) => `<div><p>${label}</p><input id="r${n}"></div>`;
    const s = await open(t, SEARCH + box("Full name", 1) + box("City", 2) + '<div>About you <i>0/500</i><input name="about" aria-label="About you"></div>', { ai: true });
    const answers = { ...ANSWERS, "About you": "Hello" };
    html = SEARCH + box("Full name", 8) + box("City", 9) + '<div>About you <i>5/500</i><input name="about" aria-label="About you"></div>';
    await s.page.reload();
    await s.fill(answers);
    assert.deepEqual(await s.page.evaluate(() => [...document.querySelectorAll("input")].map((el) => el.value)), ["", "Jane Doe", "Springfield", "Hello"]);
  });

  browserTest("a form the AI read, after an AI fill that the page reader read back", async (t) => {
    const s = await open(t, SEARCH + NAME + CITY + text("email", "Email"), { ai: true });
    const { fields } = await finalizeDrivenSession(s.id, "claude");
    assert.notDeepEqual(fields.map((f) => f.id), s.fields.map((f) => f.id));
    await s.fill(ANSWERS);
    assert.deepEqual(await s.values(), { search: "", name: "Jane Doe", city: "Springfield", email: "" });
  });

  browserTest("a form the AI helper reached and the AI read", async (t) => {
    const s = await open(t, NAME + CITY);
    // The page reader sees two boxes without a label, which is no application form to it.
    html = SEARCH + ["full name", "city"].map((what, i) => `<p><input name="box${i}" placeholder="Type your ${what}"></p>`).join("");
    await s.page.reload();
    const { fields } = await finalizeDrivenSession(s.id, "claude");
    assert.deepEqual(fields.map((f) => f.label), ["Type your full name", "Type your city"]);
    for (const reloaded of [false, true]) {
      if (reloaded) await s.page.reload();
      await s.fill({ "Type your full name": "Jane Doe", "Type your city": "Springfield" }, fields);
      assert.deepEqual(await s.values(), { search: "", box0: "Jane Doe", box1: "Springfield" }, `reloaded: ${reloaded}`);
    }
  });

  browserTest("the AI helper ended on a page that is no application form", async (t) => {
    const s = await open(t, NAME + CITY + text("email", "Email"));
    await s.page.evaluate(() => { document.forms[0].innerHTML = '<input name="keyword" aria-label="Keyword"><input name="office" aria-label="Office">'; });
    assert.equal(await finalizeDrivenSession(s.id), null);
    const result = await s.fill(ANSWERS);
    assert.deepEqual(await s.values(), { keyword: "", office: "" });
    assert.match(unread(result), /Full name, City/);
  });
});
