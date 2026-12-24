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
// the options of a question last one first. No model runs. Windows cannot start the
// script itself: there the app starts the file that claude.ps1 names (cli-launch.mjs).
const bin = join(root, "bin");
mkdirSync(bin);
const cli = `#!${process.execPath}
const { controls } = JSON.parse(process.argv.join("\\n").split("\\n").find((line) => line.startsWith('{"title"')));
console.log(JSON.stringify(controls.map((c) => ({ n: c.n, skip: /search/i.test(c.placeholder || ""), label: c.aria || c.placeholder || (c.options ? c.name : c.context), type: c.type === "select-one" ? "select" : c.type, options: c.options?.reverse() }))));
`;
for (const file of ["claude", "claude.cjs"]) writeFileSync(join(bin, file), cli, { mode: 0o755 });
writeFileSync(join(bin, "claude.ps1"), '& "node$exe" "$basedir/claude.cjs" $args\n');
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

  browserTest("another question under the same name after a reload", async (t) => {
    const ask = (words, ai) => `<div><label for="far">${words}</label></div><div><input id="far" name="far"></div>`
      // The page reader has no words for this one but its name.
      + (ai ? `<div>${words}</div><div><input name="why"></div>` : "")
      + `<fieldset><legend>${words}</legend>${["Yes", "No"].map((v) => `<div><input type="radio" name="car" value="${v}" aria-label="${v}"></div>`).join("")}</fieldset>`;
    const asked = "Can you travel";
    for (const ai of [true, false]) {
      const s = await open(t, NAME + ask(asked, ai), { ai });
      const [name, ...both] = s.fields.map((f) => f.id);
      for (const [words, far] of [[asked, "Yes"], ["Do you own a car", ""], [`${asked} without a car`, ""]]) {
        html = NAME + ask(words, ai);
        await s.page.reload();
        const result = await s.fillById({ [name]: "Jane Doe", ...Object.fromEntries(both.map((id) => [id, "Yes"])) });
        assert.deepEqual(await s.values(), { name: "Jane Doe", far, ...(ai ? { why: far } : {}), ...(far ? { car: "Yes" } : {}) }, `ai: ${ai}, ${words}`);
        assert.deepEqual(result.steps.map((step) => step.ok), [true, ...both.map(() => !!far)]);
        assert.equal(!unread(result), !!far);
      }
    }
  });

  browserTest("a form the AI read whose boxes stay while the text around them changes", async (t) => {
    // One div around all of it. Two boxes have a label, one has no name.
    const s = await open(t, `<div><p><label for="who">Your name</label> <input id="who" name="who"></p><p id="top">Town <input name="town"></p>
      <p>Color <b id="shown">Choose</b> <input id="shade"></p><p><select name="state"><option>Choose</option></select></p>
      <fieldset><legend>Shift</legend>${["Day", "Night"].map((v) => `<label><input type="radio" name="shift" value="${v}">${v}</label>`).join("")}<p id="why"></p></fieldset>
      <p><label for="start">Start</label> <input id="start" name="start"></p></div>`, { ai: true });
    const [who, town, shade, state, shift, start] = s.fields.map((f) => f.id);
    await s.fillById({ [who]: "Jane", [town]: "Springfeld", [shift]: "Day" });
    await s.page.evaluate(() => {
      document.querySelector("#top").insertAdjacentHTML("afterbegin", "<b>Please check this. </b>");
      document.querySelector("#top").insertAdjacentHTML("afterend", '<p>Street <input name="street"></p>');
      document.querySelector("#shown").textContent = "Green";
      document.querySelector("#why").innerHTML = 'Please explain <input name="why">';
      document.forms[0].state.innerHTML = "<option>Choose</option><option>Oregon</option>";
      document.forms[0].start.type = "date";
    });
    const result = await s.fillById({ [who]: "Jane Doe", [town]: "Springfield", [shade]: "Dark", [state]: "Oregon", [shift]: "Night", [start]: "2030-01-02" });
    assert.deepEqual(await s.values(), { who: "Jane Doe", town: "Springfield", street: "", state: "Oregon", shift: "Night", why: "", start: "2030-01-02" });
    assert.equal(await s.page.locator("#shade").inputValue(), "Dark");
    assert.deepEqual(result.issues, []);
  });

  browserTest("a box whose error message is a label, and one that counts down in its label", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, NAME + '<div>Mail <input id="mail" name="mail" placeholder="Your address"></div><div><label>About you <i>500 characters left</i><input name="about"></label></div>', { ai });
      const [name, mail, about] = s.fields.map((f) => f.id);
      await s.fillById({ [name]: "Jane Doe", [mail]: "jane@x", [about]: "Hello" });
      await s.page.evaluate(() => {
        document.querySelector("#mail").insertAdjacentHTML("afterend", '<label class="error" for="mail">Please enter a valid address</label>');
        document.querySelector("i").textContent = "495 characters left";
      });
      const result = await s.fillById({ [name]: "Jane Doe", [mail]: "jane@x.example", [about]: "Hello there" });
      assert.deepEqual(await s.values(), { name: "Jane Doe", mail: "jane@x.example", about: "Hello there" }, `ai: ${ai}`);
      assert.equal(unread(result), "");
    }
  });

  browserTest("a second entry with the same words, once the first one counts down", async (t) => {
    const job = '<div><label>Describe this job <input name="job[]"> <i>500 characters left</i></label></div>';
    // The page adds a new row, or a copy of the first one, our tag included.
    for (const [ai, copied] of [[true, false], [true, true], [false, false], [false, true]]) {
      const s = await open(t, NAME + job, { ai });
      const [name, first] = s.fields.map((f) => f.id);
      await s.fillById({ [name]: "Jane Doe", [first]: "Hello" });
      await s.page.evaluate(([more, copied]) => {
        const copy = document.querySelector("i").closest("div").cloneNode(true);
        copy.querySelector("input").value = "";
        document.querySelector("i").textContent = "495 characters left";
        if (copied) document.forms[0].append(copy);
        else document.forms[0].insertAdjacentHTML("beforeend", more);
      }, [job, copied]);
      // It could be either one, so neither gets the new answer. Nor on a second
      // try, or once there is a third one.
      for (const more of ["", "", job]) {
        await s.page.evaluate((html) => document.forms[0].insertAdjacentHTML("beforeend", html), more);
        const result = await s.fillById({ [name]: "Jane Doe", [first]: "Hello there" });
        assert.deepEqual(await s.page.locator('[name="job[]"]').evaluateAll((els) => els.map((el) => el.value).join()), more ? "Hello,," : "Hello,", `ai: ${ai}, copied: ${copied}`);
        assert.match(unread(result), /Describe this job/);
      }
    }
  });

  browserTest("a second entry on a page that numbers its entries by name", async (t) => {
    const job = (name) => `<div><label>Describe this job <input name="${name}"> <i>500 characters left</i></label></div>`;
    // Either the copy gets a new name, or the first entry does.
    for (const ai of [true, false]) for (const [before, after] of [["job0", ["job0", "job1"]], ["job[]", ["job[0]", "job[]"]]]) {
      const s = await open(t, NAME + job(before), { ai });
      const [name, first] = s.fields.map((f) => f.id);
      await s.fillById({ [name]: "Jane Doe", [first]: "Hello" });
      await s.page.evaluate((names) => {
        const row = document.querySelector("i").closest("div");
        const copy = row.cloneNode(true);
        copy.querySelector("input").value = "";
        document.querySelector("i").textContent = "495 characters left";
        [row, copy].forEach((el, i) => { el.querySelector("input").name = names[i]; });
        document.forms[0].append(copy);
      }, after);
      const result = await s.fillById({ [name]: "Jane Doe", [first]: "Hello there" });
      assert.deepEqual(await s.values(), { name: "Jane Doe", [after[0]]: "Hello", [after[1]]: "" }, `ai: ${ai}`);
      assert.match(unread(result), /Describe this job/);
    }
  });

  browserTest("two entries that count down to the same number", async (t) => {
    const job = '<div><label>Describe this job <input name="job[]"> <i>500 characters left</i></label></div>';
    for (const ai of [true, false]) {
      const s = await open(t, NAME + job, { ai });
      const add = (n) => s.page.evaluate(([html, n]) => {
        document.querySelectorAll("i")[n].textContent = "495 characters left";
        document.forms[0].insertAdjacentHTML("beforeend", html);
      }, [job, n]);
      const [name, first] = s.fields.map((f) => f.id);
      await s.fillById({ [name]: "Jane Doe", [first]: "Hello" });
      await add(0);
      const { fields } = await finalizeDrivenSession(s.id, "claude");
      const second = fields[2].id;
      await s.fillById({ [second]: "World" }, fields);
      await add(1);
      const result = await s.fillById({ [second]: "Earth" }, fields);
      assert.deepEqual(await s.page.locator('[name="job[]"]').evaluateAll((els) => els.map((el) => el.value)), ["Hello", "World", ""], `ai: ${ai}`);
      assert.match(unread(result), /Describe this job/);
    }
  });

  browserTest("boxes without a name that move on to other questions and back", async (t) => {
    const ask = (...all) => all.map((words) => `<p><input aria-label="${words}"></p>`).join("");
    for (const ai of [true, false]) {
      const s = await open(t, ask("City", "Phone"), { ai });
      const [city, phone] = s.fields.map((f) => f.id);
      for (const all of [["City", "Phone"], ["Country", "City", "Phone"], ["City", "Phone"]]) {
        await s.page.evaluate((all) => {
          const boxes = document.forms[0].querySelectorAll("p");
          boxes.forEach((p, i) => { if (all[i]) p.firstChild.value = ""; else p.remove(); });
          for (let i = boxes.length; i < all.length; i += 1) document.forms[0].insertAdjacentHTML("beforeend", "<p><input></p>");
          document.querySelectorAll("p input").forEach((el, i) => el.setAttribute("aria-label", all[i]));
        }, all);
        const result = await s.fillById({ [city]: "Springfield", [phone]: "555 0100" });
        const values = await s.page.locator("p input").evaluateAll((els) => els.map((el) => el.value));
        assert.deepEqual(values, all.map((words) => ({ City: "Springfield", Phone: "555 0100" })[words] ?? ""), `ai: ${ai}`);
        assert.equal(unread(result), "");
      }
    }
  });

  browserTest("a question above others that differ from it in a number only", async (t) => {
    const pay = (year) => [`pay${year}`, `Pay in ${year}`];
    for (const ai of [true, false]) {
      const s = await open(t, NAME + text(...pay(2024)) + text(...pay(2025)), { ai });
      const [name, first, second] = s.fields.map((f) => f.id);
      // The page keeps its boxes and moves the words on, as a list without keys does.
      await s.page.evaluate((rows) => {
        document.forms[0].insertAdjacentHTML("beforeend", "<p><input></p>");
        rows.forEach(([name, label], i) => {
          const el = document.forms[0].elements[i + 1];
          el.name = name;
          el.setAttribute("aria-label", label);
        });
      }, [2023, 2024, 2025].map(pay));
      const result = await s.fillById({ [name]: "Jane Doe", [first]: "100", [second]: "200" });
      assert.deepEqual(await s.values(), { name: "Jane Doe", pay2023: "", pay2024: "100", pay2025: "200" }, `ai: ${ai}`);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("a form the AI read with one more question, and ids that go by place", async (t) => {
    const ask = (...all) => all.map((words, i) => `<div>${words}<div><input id="r${i}"></div></div>`).join("");
    const s = await open(t, NAME + ask("Town", "Street"), { ai: true });
    const [name, town, street] = s.fields.map((f) => f.id);
    html = NAME + ask("County", "Town", "Street");
    await s.page.reload();
    await s.fillById({ [name]: "Jane Doe", [town]: "Springfield", [street]: "Main" });
    assert.deepEqual(await s.page.evaluate(() => [...document.querySelectorAll("input")].map((el) => el.value)), ["Jane Doe", "", "Springfield", "Main"]);
  });

  browserTest("a form with a radio button that has no name", async (t) => {
    const s = await open(t, '<p><label><input type="radio" value="a"> Remote</label></p>' + NAME + CITY);
    await s.fill(ANSWERS);
    assert.deepEqual(await s.values(), { name: "Jane Doe", city: "Springfield" });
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

  browserTest("a label that counts down on a form the AI read, after an AI fill", async (t) => {
    const s = await open(t, NAME + CITY + '<div><label>Email <input name="email"> <i>50 characters left</i></label></div>', { ai: true });
    const email = s.fields[2].id;
    await finalizeDrivenSession(s.id, "claude");
    await s.page.evaluate(() => { document.querySelector("i").textContent = "35 characters left"; });
    const result = await s.fillById({ [email]: "jane@x.example" });
    assert.deepEqual(await s.values(), { name: "", city: "", email: "jane@x.example" });
    assert.equal(unread(result), "");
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
