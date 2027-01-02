// An answer belongs to the question the person was shown. Two readers give those questions
// their ids: the page reader, and the AI for a form the page reader cannot make sense of.
// When a later read handed the ids out by position again, answers went into other
// questions' boxes and were reported as filled.
//
// Every request is answered by the test. No application or candidate data leaves it.
//
// Run from web/: node --experimental-strip-types --test tests/lib/apply-fill-keeps-boxes.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const waits = process.env.TEST_CLI_WAITS;
if (waits) {
  require("node:fs").writeFileSync(waits + "/asked", "");
  while (!require("node:fs").existsSync(waits + "/go")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
const { controls } = JSON.parse(process.argv.join("\\n").split("\\n").find((line) => line.startsWith('{"title"')));
console.log(JSON.stringify(controls.map((c) => ({ n: c.n, skip: /search/i.test(c.placeholder || ""), label: c.aria || c.placeholder || (c.options ? c.name : c.context), type: c.type === "select-one" ? "select" : c.type, options: c.options?.reverse() }))));
`;
for (const file of ["claude", "claude.cjs"]) writeFileSync(join(bin, file), cli, { mode: 0o755 });
writeFileSync(join(bin, "claude.ps1"), '& "node$exe" "$basedir/claude.cjs" $args\n');
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const { setHostResolver } = await import("../../../liveness-browser.mjs");
const { openSession, closeSession, fillSession, finalizeDrivenSession, getSession, refusedDestination, restoreTags } = await import("../../src/lib/apply/session.ts");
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
const PDF = join(root, "jane-doe.pdf");
writeFileSync(PDF, "%PDF-1.4 made up");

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
          // openSession waits over a second for a real page to finish drawing. These forms are whole when they load.
          const wait = page.waitForTimeout.bind(page);
          page.waitForTimeout = (ms) => wait(Math.min(ms, 20));
          // After a fill the page has to be quiet for three seconds before it is released.
          // apply-fill-submit-block.test.mjs covers that wait. Here it would only add up,
          // to minutes in all, so this page's clock jumps ahead each time it is read.
          await page.addInitScript(() => {
            const now = Date.now;
            let reads = 0;
            Date.now = () => now() + 4000 * reads++;
          });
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
    const fillById = async (answers, fields = opened.fields, edited = []) => {
      const res = await POST(new Request("http://fixture.invalid/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: opened.id, fields, answers, edited, handoff: true }),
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

  browserTest("a box whose question changed in any way", async (t) => {
    const box = (name, label) => `<div><label for="${name}">${label}</label> <input id="${name}" name="${name}"></div>`;
    // The last two are an error message and a counter in the label.
    const labels = { team: ["Team", "Team lead you reported to"], pay: ["Pay in 2024", "Pay in 2025"], town: ["Town", "Town Please enter a town"], about: ["About you 0/500", "About you 5/500"], essay: ["At school", "At your last job"].map((end) => `${"Describe a project you are proud of at work. ".repeat(4)}${end}`), day: ["Day", "Day"] };
    const form = (now) => Object.entries(labels).map(([name, words]) => box(name, words[now])).join("")
      + ["<h4>State</h4><input name='state'>", "<input name='state' aria-label='Nationality'>"][now].replace(/.*/, "<div>$&</div>")
      + `<div><span>${["Street", "Employer"][now]}</span> <input name="street"></div>`;
    for (const ai of [true, false]) for (const fewer of [false, true]) {
      const s = await open(t, NAME + text("mail", "Email") + `<div id="ask">${form(0)}</div>`, { ai });
      const old = Object.fromEntries(s.fields.map((f, i) => [f.id, ["Jane Doe", ""][i] ?? "Old answer"]));
      // Only the AI is given the text beside a box without a label.
      if (!ai) delete old[s.fields.at(-1).id];
      // The boxes stay and get new words. With one box fewer, the places move too.
      await s.page.evaluate(([html, fewer]) => {
        const next = document.createElement("div");
        next.innerHTML = html;
        document.querySelectorAll("#ask > div").forEach((div, i) => {
          const input = div.querySelector("input");
          const to = next.children[i];
          if (input.name === "day") input.type = "email";
          input.setAttribute("aria-label", to.querySelector("input").getAttribute("aria-label") ?? "");
          to.querySelector("input").replaceWith(input);
          div.replaceChildren(...to.childNodes);
        });
        if (fewer) document.forms[0].mail.remove();
      }, [form(1), fewer]);
      const none = { name: "Jane Doe", ...(fewer ? {} : { mail: "" }), team: "", pay: "", town: "", about: "", essay: "", day: "", state: "", street: "" };
      const result = await s.fillById(old);
      assert.deepEqual(await s.values(), none, `ai: ${ai}, fewer: ${fewer}`);
      assert.deepEqual(result.steps.filter((step) => step.ok).map((step) => step.label), ["Full name"]);
      assert.match(unread(result), /Team, Pay in 2024, Town/);
      // The old words may be another question by now, so they do not bring the answers back.
      await s.page.evaluate((html) => { document.querySelector("#ask").innerHTML = html; }, form(0));
      await s.fillById(old);
      assert.deepEqual(await s.values(), none, `ai: ${ai}, fewer: ${fewer}`);
    }
  });

  browserTest("a box with a label, while the text beside it changes", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, NAME + '<div><label for="about">About you</label> <input id="about" name="about"> <i>0/500</i></div>', { ai });
      const [name, about] = s.fields.map((f) => f.id);
      await s.fillById({ [name]: "Jane Doe", [about]: "Hello" });
      await s.page.evaluate(() => { document.querySelector("i").textContent = "5/500 Please write a little more"; });
      const result = await s.fillById({ [name]: "Jane Doe", [about]: "Hello there" });
      assert.deepEqual(await s.values(), { name: "Jane Doe", about: "Hello there" }, `ai: ${ai}`);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("two reads of one form at the same time", async (t) => {
    const s = await open(t, NAME + CITY);
    // Only the AI makes sense of this one, and the second read starts while the AI has the first.
    html = SEARCH + ["full name", "city"].map((what, i) => `<p><input name="box${i}" placeholder="Type your ${what}"></p>`).join("");
    await s.page.reload();
    const asked = join(root, "asked");
    const go = join(root, "go");
    process.env.TEST_CLI_WAITS = root;
    const reads = [finalizeDrivenSession(s.id, "claude")];
    try {
      for (let left = 1500; !existsSync(asked) && left > 0; left--) await s.page.waitForTimeout(20);
      assert.ok(existsSync(asked), "the CLI did not start");
      await s.page.evaluate(() => { document.forms[0].box1.placeholder = "Type your employer"; });
      delete process.env.TEST_CLI_WAITS;
      reads.push(finalizeDrivenSession(s.id, "claude"));
      await reads[1];
    } finally {
      delete process.env.TEST_CLI_WAITS;
      writeFileSync(go, "");
    }
    const [first, second] = await Promise.all(reads);
    const [city, employer] = [first, second].map((r) => r.fields[1]);
    assert.deepEqual([city.label, employer.label], ["Type your city", "Type your employer"]);
    assert.notEqual(city.id, employer.id);
    const result = await s.fillById({ [city.id]: "Springfield" }, first.fields);
    assert.equal((await s.values()).box1, "");
    assert.match(unread(result), /Type your city/);
  });

  browserTest("a form whose frame moved to a site that is never filled", async (t) => {
    const s = await open(t, NAME + CITY);
    const { page } = getSession(s.id);
    const frame = (src) => `<iframe src="https://${src}"></iframe>`;
    const forms = { "/form": frame("jobs.example.test/apply") + frame("jobs.example.test/other"), "/apply": NAME + CITY, "/other": "", "/moved": CITY, "/more": NAME + text("a", "One") + text("b", "Two") };
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<title>Fictional role</title><form>${forms[new URL(route.request().url()).pathname] ?? ""}</form>` }));
    await page.reload({ waitUntil: "networkidle" });
    const { fields } = await finalizeDrivenSession(s.id);
    // Another frame has the most boxes now, so looking at that one is not enough.
    const [form, other] = page.frames().slice(1);
    await form.goto("https://acme.wd1.myworkdayjobs.com/moved");
    await other.goto("https://jobs.example.test/more");
    const result = await s.fill(ANSWERS, fields);
    assert.ok(result.unsupported, JSON.stringify(result));
    assert.equal(getSession(s.id), undefined);
  });

  browserTest("a form that changes between two reads that overlap", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, SEARCH + NAME + CITY, { ai });
      const { frame } = getSession(s.id);
      const evaluate = frame.evaluate;
      frame.evaluate = async (...args) => {
        const seen = await evaluate.apply(frame, args);
        frame.evaluate = evaluate;
        // Before this read writes its ids, there is one more question and another request reads the form.
        await s.page.evaluate((more) => document.forms[0].insertAdjacentHTML("afterbegin", more), text("boss", "Your manager"));
        await restoreTags(s.id, s.fields);
        return seen;
      };
      const result = await s.fill(ANSWERS);
      // The other request's ids are still there, on the right boxes.
      assert.deepEqual(await s.values(), { boss: "", search: "", name: "Jane Doe", city: "Springfield" }, `ai: ${ai}`);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("a form that moved to another site", async (t) => {
    for (const ai of [true, false]) {
      const s = await open(t, SEARCH + NAME + CITY, { ai });
      await s.page.goto("https://careers.other.test/form");
      const result = await s.fill(ANSWERS);
      assert.deepEqual(await s.values(), { search: "", name: "", city: "" }, `ai: ${ai}`);
      assert.match(unread(result), /Full name, City/);
    }
  });

  browserTest("a page that moved to a site that is never filled, right after the AI helper's form was checked", async (t) => {
    const s = await open(t, NAME + text("mail", "Email") + '<p><label>Resume <input type="file" name="resume"></label></p>');
    // Greenhouse's list of questions is fetched between that check and the upload.
    getSession(s.id).url = "https://boards.greenhouse.io/acme/jobs/1";
    const real = globalThis.fetch;
    globalThis.fetch = async () => {
      await s.page.goto("https://acme.wd1.myworkdayjobs.com/form");
      return new Response("", { status: 404 });
    };
    const { fields } = await finalizeDrivenSession(s.id).finally(() => { globalThis.fetch = real; });
    const { steps } = await fillSession(s.id, {}, fields, PDF);
    assert.equal(new URL(s.page.url()).host, "acme.wd1.myworkdayjobs.com");
    assert.equal(await s.page.evaluate(() => document.forms[0].resume.files.length), 0);
    assert.deepEqual(steps.map((step) => step.ok), [false]);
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

  browserTest("two boxes with the same words, once one is gone and the other is drawn again", async (t) => {
    const job = text("job[]", "Employer");
    const s = await open(t, NAME + job + job + CITY);
    const [name, one, two, city] = s.fields.map((f) => f.id);
    const answers = { [name]: "Jane Doe", [one]: "Acme", [two]: "Globex", [city]: "Springfield" };
    await s.fillById(answers);
    html = NAME + text("note", "Note") + job + CITY;
    await s.page.evaluate((next) => { document.forms[0].innerHTML = next; }, html);
    const result = await s.fillById(answers);
    assert.deepEqual(await s.page.evaluate(() => [...document.querySelectorAll("input")].map((el) => el.value)), ["Jane Doe", "", "", "Springfield"]);
    assert.match(unread(result), /Employer.*Employer/);
  });

  // The Fill route's steps, with a CV. The names stand in for the ones Greenhouse's list gives two "Attach" boxes.
  const attach = async (s, names = []) => {
    const files = s.fields.filter((f) => f.type === "file");
    const fields = s.fields.map((f) => ({ ...f, label: names[files.indexOf(f)] ?? f.label }));
    await restoreTags(s.id, fields);
    await refusedDestination(s.id);
    await fillSession(s.id, {}, fields, PDF, "Jane-Doe-Engineer.pdf");
    return s.page.evaluate(() => [...document.querySelectorAll("[type=file]")].map((el) => el.files.length));
  };
  const upload = (what, more = 'name="file"') => `<p><label><span>${what}</span><input type="file" ${more}></label></p>`;
  const redraw = (s, next) => s.page.evaluate((next) => { document.forms[0].innerHTML = next; }, next);
  const relabel = (s, what) => s.page.evaluate((what) => { document.querySelector("span").textContent = what; }, what);

  browserTest("two uploads with the same words, once the one for the résumé is gone", async (t) => {
    const names = ["Resume", "Cover letter"];
    for (const ai of [false, true]) {
      const two = await open(t, NAME + upload("Attach", "") + upload("Attach", ""), { ai });
      assert.deepEqual(await attach(two, names), [1, 0]);
      await redraw(two, NAME + text("note", "Note") + upload("Attach", ""));
      assert.deepEqual(await attach(two, names), [0], `ai: ${ai}`);
      // The other one was not on the form when it was read, but it has its own id.
      const one = await open(t, NAME + upload("Attach", 'id="resume"'), { ai });
      assert.deepEqual(await attach(one, names), [1]);
      await redraw(one, NAME + text("note", "Note") + upload("Attach", 'id="cover_letter"'));
      assert.deepEqual(await attach(one, names), [0], `ai: ${ai}`);
    }
  });

  browserTest("an upload whose label became the name of the file", async (t) => {
    for (const [ai, shown] of [[false, "Jane-Doe-Engineer.pdf"], [true, "Resume Jane-Doe-Engineer.pdf120 KB"]]) {
      const s = await open(t, NAME + upload("Resume") + '<div id="more"></div>', { ai });
      assert.deepEqual(await attach(s, ["Resume"]), [1]);
      // The page cleared the box after the upload, and may add another one.
      await s.page.locator("[type=file]").evaluate((el) => { el.value = ""; });
      await relabel(s, shown);
      await s.page.evaluate((more) => { document.querySelector("#more").innerHTML = more; }, upload("Resume"));
      assert.deepEqual(await attach(s, ["Resume"]), [1, 0], shown);
    }
  });

  browserTest("an upload box that the page uses for the next document", async (t) => {
    for (const what of ["Cover letter", "Cover letter (e.g. cover-letter.pdf)", "Signed form.pdf"]) {
      for (const [form, next] of [
        [upload("Resume")],
        // The box that is left asks for the other document, which was on the form before.
        [upload("Resume") + upload(what), (s) => s.page.evaluate(() => document.querySelectorAll("p")[2].remove())],
        [upload("Resume"), (s) => redraw(s, NAME + upload(what))],
      ]) {
        const s = await open(t, NAME + form);
        const { id } = s.fields.find((f) => f.label === "Resume");
        await attach(s);
        await relabel(s, what);
        await next?.(s);
        await attach(s);
        assert.notEqual(await s.page.locator("[type=file]").getAttribute("data-co-field"), id, what);
      }
    }
  });

  browserTest("a box whose label holds the suggestions for what was typed", async (t) => {
    // As on Lever's forms.
    for (const ai of [true, false]) {
      const s = await open(t, NAME + '<label><div>Current location</div><input name="location"><div class="dropdown-container"><div class="dropdown-results"></div><div class="dropdown-no-results">No location found</div></div></label>', { ai });
      const [name, place] = s.fields.map((f) => f.id);
      if (!ai) assert.equal(s.fields[1].label, "Current location");
      await s.fillById({ [name]: "Jane Doe", [place]: "Springfeld" });
      await s.page.evaluate(() => { document.querySelector(".dropdown-results").textContent = "Springfield, Oregon"; });
      const result = await s.fillById({ [name]: "Jane Doe", [place]: "Springfield" });
      assert.deepEqual(await s.values(), { name: "Jane Doe", location: "Springfield" }, `ai: ${ai}`);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("two boxes with the same words, on a form the AI had to reach", async (t) => {
    const s = await open(t, SEARCH, { ai: true });
    assert.ok(s.needsDrive);
    const employer = '<p><label>Employer <input name="employer[]"></label></p>';
    html = NAME + text("mail", "Email") + employer + employer;
    await s.page.reload();
    const { fields } = await finalizeDrivenSession(s.id);
    const result = await s.fillById(Object.fromEntries(fields.map((f, i) => [f.id, ["Jane Doe", "", "Acme", "Globex"][i]])), fields);
    assert.deepEqual(await s.page.evaluate(() => [...document.querySelectorAll("[name='employer[]']")].map((e) => e.value)), ["Acme", "Globex"]);
    assert.deepEqual(result.issues, []);
  });

  browserTest("a page that is no form when the AI stops, with the old words on another box", async (t) => {
    const job = (left) => `<p><label>Describe this job <input name="job[]"> <i>${left} characters left</i></label></p>`;
    const s = await open(t, NAME + text("mail", "Email") + job(500));
    const [name, , about] = s.fields.map((f) => f.id);
    await s.fillById({ [name]: "Jane Doe", [about]: "Hello" });
    await s.page.evaluate((more) => {
      document.querySelector("i").textContent = "495 characters left";
      document.querySelector("[name='job[]']").closest("p").insertAdjacentHTML("afterend", more);
      for (const input of document.querySelectorAll("input:not([name='job[]'])")) input.remove();
    }, job(500));
    assert.equal(await finalizeDrivenSession(s.id), null);
    const result = await s.fillById({ [name]: "Jane Doe", [about]: "Hello there" });
    assert.deepEqual(await s.page.evaluate(() => [...document.querySelectorAll("input")].map((e) => e.value)), ["Hello", ""]);
    assert.match(unread(result), /Full name, Describe this job/);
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

  const VISA = "Do you need visa sponsorship?";
  const yesNo = (name) => ["Yes", "No"].map((v) => `<label><input type="radio" name="${name}" value="${v}">${v}</label>`).join("");
  const pick = (name) => `<select name="${name}"><option value="">Select</option><option>Yes</option><option>No</option></select>`;
  /** Yes to the visa question brings up `more` in the same block, and No takes it away. */
  const visaForm = (control, more, { drawn = false } = {}) => `${NAME}<div class="field"><h4>${VISA}</h4>${control}<div id="more" ${drawn ? "hidden" : ""}>${drawn ? more : ""}</div></div>
    <script>for (const el of document.querySelectorAll("[name=visa]")) el.onchange = () => {
      const yes = el.value === "Yes";
      ${drawn ? "document.querySelector('#more').hidden = !yes" : `document.querySelector('#more').innerHTML = yes ? ${JSON.stringify(more)} : ''`};
    };</script>`;
  // The visa answer is one the person typed: the app does not fill one it made up.
  const fillVisa = async (s, visa) => {
    const [name, asked] = s.fields.map((f) => f.id);
    return s.fillById({ [name]: "Jane Doe", [asked]: visa }, s.fields, [asked]);
  };

  browserTest("a corrected answer, once Yes brought up a follow-up box under the same heading", async (t) => {
    const which = '<label>Which visa? <input name="which"></label>';
    // The third one has a star of its own.
    for (const control of [yesNo("visa"), pick("visa"), `<span>*</span>${yesNo("visa")}`, '<input name="visa" placeholder="Yes or No">']) for (const drawn of [false, true]) {
      const s = await open(t, visaForm(control, which, { drawn }));
      assert.deepEqual(s.fields.map((f) => f.label), ["Full name", VISA]);
      // More than one round: the follow-up box has an id of its own from the second fill on.
      for (const visa of ["Yes", "Yes", "No", "Yes", "No"]) {
        const result = await fillVisa(s, visa);
        const values = await s.values();
        assert.equal(values.visa, visa, `drawn: ${drawn}, ${control}`);
        assert.equal(values.which ?? "", "");
        assert.deepEqual(result.issues, []);
      }
      // A read in between shows the question, not the control's name.
      await fillVisa(s, "Yes");
      // A text box brings the follow-up box up once it loses the focus.
      await s.page.evaluate(() => document.activeElement?.blur());
      const { fields } = await finalizeDrivenSession(s.id);
      assert.deepEqual(fields.map((f) => f.label), ["Full name", VISA, "Which visa?"]);
      assert.equal(fields[1].id, s.fields[1].id);
    }
  });

  browserTest("a second question under the heading of the first one does not get its answer", async (t) => {
    // Neither the new question nor its box has words of its own, only a name.
    for (const more of [yesNo("relocate"), pick("relocate"), '<input name="relocate">']) {
      const s = await open(t, visaForm(yesNo("visa"), more));
      await fillVisa(s, "Yes");
      const { fields } = await finalizeDrivenSession(s.id);
      assert.deepEqual(fields.map((f) => f.label), ["Full name", VISA, "relocate"]);
      await s.page.evaluate(() => { for (const el of document.querySelectorAll("[name=visa]")) el.onchange = null; });
      const result = await fillVisa(s, "No");
      const { visa, relocate = "" } = await s.values();
      assert.deepEqual({ visa, relocate }, { visa: "No", relocate: "" }, more);
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("several questions under one heading from the start", async (t) => {
    const s = await open(t, `${NAME}<div class="field"><h4>Work authorization</h4>${yesNo("authorized")}${yesNo("sponsor")}</div>`);
    for (const sponsor of ["Yes", "No"]) {
      assert.deepEqual(s.fields.map((f) => f.label), ["Full name", "authorized", "sponsor"]);
      const [name, authorized, visa] = s.fields.map((f) => f.id);
      const result = await s.fillById({ [name]: "Jane Doe", [authorized]: "Yes", [visa]: sponsor }, s.fields, [authorized, visa]);
      assert.deepEqual(await s.values(), { name: "Jane Doe", authorized: "Yes", sponsor });
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("a control that asks something else, once the follow-up box is there", async (t) => {
    // The heading has other words, or something new stands between it and the control.
    for (const [heading, between] of [["Do you need visa sponsorship later?", ""], [`<span class="label">${VISA}</span> Answer for your partner`, ""], [VISA, "<h5>Do you hold a work permit?</h5>"], [VISA, "<h5>UK</h5>"], [VISA, "<p>Do you hold a work permit?</p>"], [VISA, "Do you hold a work permit?"], [VISA, '<p style="position: fixed">Do you hold a work permit?</p>'], [VISA, '<input name="new">'], [VISA, '<input name="new" style="position: fixed">']]) {
      for (const control of [yesNo("visa"), pick("visa")]) {
        const s = await open(t, visaForm(`<div>${control}</div>`, '<label>Which visa? <input name="which"></label>'));
        await fillVisa(s, "Yes");
        await s.page.evaluate(([heading, between]) => {
          document.querySelector("h4").innerHTML = heading;
          document.querySelector("[name=visa]").closest("div").insertAdjacentHTML("afterbegin", between);
        }, [heading, between]);
        const result = await fillVisa(s, "No");
        assert.equal((await s.values()).visa, "Yes", `${heading} ${between} ${control}`);
        assert.match(unread(result), /visa sponsorship/);
      }
    }
  });

  browserTest("a new question that could be taken for one of the choices", async (t) => {
    const radio = (v) => `<input type="radio" name="visa" value="${v}" id="i${v}">`;
    const heading = (words) => `<h5>${words}</h5>`;
    const permit = "Do you hold a work permit?";
    // A choice without a label takes the words above it, a label can point at the
    // first button, and a heading can be the name of a choice.
    for (const [control, asks, first] of [
      [`<span>${radio("Yes")} Yes</span> <label>${radio("No")}No</label>`, heading(permit), "Yes"],
      [["Yes", "No"].map((v) => `${radio(v)}<label for="i${v}">${v}</label>`).join(""), `<label for="iYes">${permit}</label>`, "Yes"],
      [["UK", "US", "No"].map((v) => `<label>${radio(v)}${v}</label>`).join(""), heading("UK"), "UK"],
    ]) {
      const s = await open(t, `${NAME}<div class="field"><h4>${VISA}</h4><div id="ask">${control}</div><div id="more"></div></div>`);
      await fillVisa(s, first);
      assert.equal((await s.values()).visa, first);
      await s.page.evaluate((asks) => {
        document.querySelector("#more").innerHTML = '<label>Which visa? <input name="which"></label>';
        document.querySelector("#ask").insertAdjacentHTML("afterbegin", asks);
      }, asks);
      const result = await fillVisa(s, "No");
      assert.equal((await s.values()).visa, first, asks);
      assert.match(unread(result), /visa sponsorship/);
    }
  });

  browserTest("a group whose last option has no label, only text and a box for more", async (t) => {
    const other = '<div><span><input type="radio" name="visa" value="Other">Other</span> <input name="other"></div>';
    const s = await open(t, `${NAME}<div><div><h4>${VISA}</h4>${yesNo("visa")}</div>${other}</div>`);
    for (const visa of ["Yes", "No"]) {
      const result = await fillVisa(s, visa);
      assert.deepEqual(await s.values(), { name: "Jane Doe", visa, other: "" });
      assert.deepEqual(result.issues, []);
    }
  });

  browserTest("a searchable list keeps its question while it shows the chosen answer", async (t) => {
    const list = (own = "") => `<div class="select__control"><div class="select__single-value">Yes</div>${own}<div><input role="combobox" name="visa"></div></div>`;
    // A list can keep an input of its own ahead of the one it is read by. An input in another box is not its own.
    for (const [html, kept] of [[list(), true], [list('<input tabindex="-1">'), true], [`<div class="select__more"><input name="more"></div>${list()}`, false]]) {
      const s = await open(t, `${NAME}<div class="field"><h4>${VISA}</h4>${html}<div id="more"></div></div>`);
      assert.deepEqual(s.fields.map((f) => f.label), ["Full name", VISA]);
      await s.page.evaluate(() => { document.querySelector("#more").innerHTML = '<label>Which visa? <input name="which"></label>'; });
      const { fields } = await finalizeDrivenSession(s.id);
      assert.deepEqual(fields.map((f) => f.label), ["Full name", kept ? VISA : "visa", "Which visa?"], html);
      assert.equal(fields[1].id === s.fields[1].id, kept, html);
    }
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
