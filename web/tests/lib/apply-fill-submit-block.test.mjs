// A form that submits itself while career-ops fills it must not send the
// application, and afterwards the human still can. Fill and the AI drive share
// the block and its release. apply-drive-submit-block.browser.test.mjs has the
// drive's own clicks.
//
// Every request is answered by the test. No application or candidate data leaves it.
//
// Run from web/: node --experimental-strip-types --test tests/lib/apply-fill-submit-block.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { toolRequired } from "../../../tests/required-tools.mjs";
import "../helpers/web-ts-alias-loader.mjs";

const root = mkdtempSync(join(tmpdir(), "apply-fill-block-"));
process.env.CAREER_OPS_ROOT = root;
delete process.env.CAREER_OPS_PROFILE;

const { extractForm } = await import("../../src/lib/apply/extract.ts");
const { fillSession, handoffSession } = await import("../../src/lib/apply/session.ts");
const { armSubmitBlock, endDrive, executeAction, handOver, takeDrive } = await import("../../src/lib/apply/drive-action.mjs");
const { POST } = await import("../../src/app/api/apply/fill/route.ts");
const { POST: drivePost } = await import("../../src/app/api/apply/drive/route.ts");

// A stand-in for the planner CLI: it types each listed answer into the field of that
// name, one per turn, and then says it is done, or stuck when there is no such field. No
// model runs.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "claude"), `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2), again = args.indexOf("--resume");
const id = again < 0 ? String(process.pid) : args[again + 1];
const prompt = args[again < 0 ? args.indexOf("-p") + 1 : again + 2] || "";
const memory = ${JSON.stringify(join(bin, "turns-"))} + id;
const todo = again < 0 ? [...prompt.matchAll(/^- "(.+?)": (.+)$/gm)].map((m) => [m[1], m[2]]) : JSON.parse(readFileSync(memory, "utf8"));
const next = todo.shift();
writeFileSync(memory, JSON.stringify(todo));
const ref = next && [...prompt.matchAll(/^\\[(.+?)\\] \\S+ "(.+?)"/gm)].find((m) => m[2] === next[0])?.[1];
const act = ref ? { action: "type", ref, text: next[1] } : { action: next ? "stuck" : "done" };
console.log(JSON.stringify({ result: JSON.stringify(act), session_id: id }));
`, { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const NAME = `<label>Full name <input name="name" aria-label="Full name" oninput="firstAnswer()"></label>`;
const CITY = `<label>City <input name="city" aria-label="City"></label>`;
const NOTICE = (onchange = "") => `<label>Notice period <select name="notice" onchange="${onchange}"><option>None</option><option>Two weeks</option></select></label>`;
const RESUME = `<label>Resume <input type="file" name="resume" onchange="this.form.submit()"></label>`;
const ANSWERS = { "Full name": "Jane Doe", City: "Springfield", "Notice period": "Two weeks", Team: "Platform" };
/** Submits as soon as both text answers are in: once, or every 300 ms until it goes through. */
const WHEN_COMPLETE = (once) => `<script>let sent = false; setInterval(() => {
  const form = document.forms[0];
  if (sent || !form.name.value || !form.city.value) return;
  sent = ${once}; form.requestSubmit();
}, 300)</script>`;

/** Replaces the page with a new form and presses its button, all in one handler. The
 *  rewrite drops every listener on the window. */
const REWRITE = (method = "post", within = false) => {
  const press = "document.getElementById('send').click()";
  const fresh = `<form method="${method}" action="/sent"><input name="name" aria-label="Full name"><button id="send">Send</button></form>`;
  return `<script>function rewrite() {
    document.open();
    document.write(${JSON.stringify(fresh)}${within ? ` + "<script>${press}<" + "/script>"` : ""});
    document.close();
    ${within ? "" : press}
  }</script>`;
};

/** For the human's own actions: a busy CI machine can take long over a click. */
const SLOW = { timeout: 40_000 };

const codes = (result) => result.issues.map((issue) => issue.code);

test("a form that submits itself during a fill is not sent, and the human can still send it", { concurrency: 3, timeout: 300_000 }, async (t) => {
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
  const pdf = join(root, "cv-fixture.pdf");
  writeFileSync(pdf, "%PDF-1.4\nfictional fixture\n");

  async function open(body, { action = "/sent", framed = false } = {}) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const seen = { posts: 0 };
    // Resolves when the fill types its first answer. Polling can miss a fill on a busy machine.
    let typed;
    const started = new Promise((resolve) => { typed = resolve; });
    await page.exposeFunction("firstAnswer", () => typed());
    const form = `<!doctype html><title>Fictional application</title><form method="post" action="${action}">${body}<button id="send">Send</button></form>`;
    await page.route("**/*", (route) => {
      const post = route.request().method() === "POST";
      if (post) seen.posts++;
      const outer = framed && !route.request().url().endsWith("/inner");
      return route.fulfill({ contentType: "text/html", body: post ? "received" : outer ? `<iframe src="/inner" width="700" height="500"></iframe>` : form });
    });
    await page.goto("https://jobs.example.test/form", { waitUntil: "networkidle" });
    const frame = framed ? page.frames().find((f) => f.url().endsWith("/inner")) : page.mainFrame();
    const { fields } = await extractForm(frame);
    const answers = Object.fromEntries(fields.filter((f) => ANSWERS[f.label]).map((f) => [f.id, ANSWERS[f.label]]));
    const id = crypto.randomUUID();
    globalThis.__coApplySessions.set(id, { id, frame, page, context, fields, title: "", url: page.url() });
    return {
      id, page, frame, seen, fields, answers, started,
      fill: (cv) => fillSession(id, cv ? {} : answers, fields, cv),
      post: async () => (await POST(new Request("http://fixture.invalid/api/apply/fill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: id, answers, fields, handoff: true }),
      }))).json(),
      aiFills: async () => {
        const response = await drivePost(new Request("http://fixture.invalid/api/apply/drive", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: id, cliId: "claude", goal: "full", answers: fields.map((f) => ({ id: f.id, label: f.label, value: answers[f.id] ?? "" })) }),
        }));
        const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
        return { steps: events.filter((event) => event.t === "step"), done: events.at(-1) };
      },
      humanSubmits: async (how = () => frame.click("#send", SLOW)) => {
        const before = seen.posts;
        await Promise.all([page.waitForResponse((r) => r.request().method() === "POST", SLOW), how()]);
        assert.equal(seen.posts, before + 1, "the human's own submit goes through");
      },
      /** A real mouse press. Playwright's own click waits for a navigation that the
       *  block has cancelled. */
      pressesSend: async () => {
        const [x, y] = await frame.evaluate(() => {
          const box = document.getElementById("send").getBoundingClientRect();
          return [box.x + box.width / 2, box.y + box.height / 2];
        });
        await page.mouse.click(x, y);
      },
      close: async () => {
        globalThis.__coApplySessions.delete(id);
        await context.close();
      },
    };
  }

  const cases = [];
  const add = (name, fn) => cases.push(t.test(name, fn));

  for (const [name, body, options] of [
    ["when a choice is made", NAME + NOTICE("this.form.submit()") + CITY],
    ["when every answer is in", NAME + CITY + WHEN_COMPLETE(true)],
    ["a moment after the last answer", NAME + NOTICE("setTimeout(() => this.form.requestSubmit(), 1200)")],
    ["inside an iframe", NAME + NOTICE("this.form.submit()"), { framed: true }],
    ["back to its own address", NAME + NOTICE("this.form.submit()"), { action: "/form" }],
  ]) {
    add(`a form that submits ${name}`, async () => {
      const form = await open(body, options);
      const result = await form.post();
      await form.page.waitForTimeout(700);
      assert.equal(form.seen.posts, 0, "nothing was sent");
      assert.equal(result.navigated, false);
      assert.ok(codes(result).includes("submit-stopped"), `the human is told: ${JSON.stringify(codes(result))}`);
      assert.ok(result.steps.every((step) => step.ok), "every answer still landed");
      assert.equal(result.handedOff, true);
      await form.humanSubmits();
      await form.close();
    });
  }

  add("a form that submits after a last answer that took longer than the settling time", async () => {
    // Given a menu that takes over three seconds to type into, and submits 1.5 s later
    const long = "Platform ".repeat(30).trim();
    const form = await open(`${NAME}<label>Team <input name="team" aria-label="Team" role="combobox"></label>
      <div class="select__menu"><div role="option" onclick="setTimeout(() => document.forms[0].requestSubmit(), 1500)">${long}</div></div>`);
    form.answers[form.fields.find((field) => field.label === "Team").id] = long;
    const result = await form.fill();
    await form.page.waitForTimeout(1700);
    assert.equal(form.seen.posts, 0);
    assert.ok(codes(result).includes("submit-stopped"), JSON.stringify(codes(result)));
    await form.close();
  });

  add("a page that clicks its own submit button cannot send the form with it", async () => {
    // The button sends with its own request, so only a refused click stops it.
    const form = await open(`${NAME + NOTICE("document.getElementById('apply').click()")}
      <button id="apply" onclick="event.preventDefault(); fetch('/sent', { method: 'POST' })">Apply</button>`);
    const result = await form.fill();
    await form.page.waitForTimeout(300);
    assert.equal(form.seen.posts, 0);
    assert.ok(codes(result).includes("submit-stopped"));
    await form.humanSubmits(() => form.frame.click("#apply", SLOW));
    await form.close();
  });

  for (const [how, within] of [["presses the new button", false], ["whose own script presses the new button", true]]) {
    add(`a form that rewrites itself during a fill and ${how} is not sent`, async () => {
      const form = await open(NAME + NOTICE("rewrite()") + REWRITE("post", within));
      const result = await form.post();
      await form.page.waitForTimeout(700);
      assert.equal(form.seen.posts, 0);
      assert.equal(await form.frame.locator("[name=notice]").count(), 0, "it did rewrite itself");
      assert.ok(codes(result).includes("submit-stopped"), JSON.stringify(codes(result)));
      assert.equal(result.handedOff, true);
      await form.humanSubmits(form.pressesSend);
      await form.close();
    });
  }

  add("a rewritten form that sends its answers in the address is not sent either", async () => {
    const form = await open(NAME + NOTICE("rewrite()") + REWRITE("get"));
    const result = await form.fill();
    await form.page.waitForTimeout(700);
    assert.equal(new URL(form.page.url()).pathname, "/form");
    assert.ok(codes(result).includes("submit-stopped"), JSON.stringify(codes(result)));
    await Promise.all([form.page.waitForRequest("**/sent*", SLOW), form.pressesSend()]);
    await form.close();
  });

  add("the block leaves a link alone", async () => {
    const form = await open(`${NAME}<a id="next" href="/step-2">Next page</a>`);
    await form.page.evaluate(armSubmitBlock, null);
    await Promise.all([form.page.waitForURL("**/step-2", SLOW), form.frame.click("#next", SLOW)]);
    await form.close();
  });

  add("a form that submits when the CV is attached, the last step of an AI fill too", async () => {
    const form = await open(NAME + RESUME);
    const result = await form.fill(pdf);
    await form.page.waitForTimeout(700);
    assert.equal(form.seen.posts, 0);
    assert.equal(result.steps[0].ok, true);
    assert.ok(codes(result).includes("submit-stopped"));
    await form.close();
  });

  add("a form that keeps trying to submit is not opened, and is never sent", async () => {
    const form = await open(NAME + CITY + WHEN_COMPLETE(false));
    const result = await form.post();
    await form.page.waitForTimeout(900);
    assert.equal(form.seen.posts, 0);
    assert.equal(result.handedOff, false);
    assert.ok(codes(result).includes("submit-held"));
    assert.ok(!codes(result).includes("submit-stopped"), "one message, not two");
    // Its window may be open since an earlier fill.
    assert.doesNotMatch(result.issues.find((issue) => issue.code === "submit-held").message, /did not open/);

    // Once the page gives up, a later handoff lifts the block after all.
    await form.page.evaluate(() => { document.forms[0].name.value = ""; });
    assert.equal(await handoffSession(form.id), true);
    await form.humanSubmits();
    await form.close();
  });

  // The stand-in planner is a script with a shebang line.
  if (process.platform !== "win32") {
    add("the AI fills a form that submits itself once, and the human can still send it", async () => {
      const form = await open(NAME + CITY + WHEN_COMPLETE(true));
      const { steps, done } = await form.aiFills();
      assert.equal(await form.frame.inputValue("[name=city]"), "Springfield", JSON.stringify(steps.map((step) => step.detail)));
      assert.equal(form.seen.posts, 0);
      assert.equal(done.filled, true, JSON.stringify(done));
      await form.humanSubmits();
      await form.close();
    });

    add("the AI fills a form that keeps trying to submit, and it is neither sent nor opened", async () => {
      const form = await open(NAME + CITY + WHEN_COMPLETE(false));
      const { steps, done } = await form.aiFills();
      await form.page.waitForTimeout(900);
      assert.equal(form.seen.posts, 0);
      assert.equal(await form.frame.inputValue("[name=city]"), "Springfield", JSON.stringify(steps.map((step) => step.detail)));
      assert.equal(done.filled, false);
      assert.ok(codes({ issues: done.gaps }).includes("submit-held"), JSON.stringify(done));
      await form.close();
    });
  }

  if (process.platform !== "win32") {
    add("an AI fill after a page moved does not take back that it may have been sent", async () => {
      // Given a page that sent the application itself and came back empty
      const form = await open(NAME + CITY + NOTICE("fetch('/sent', { method: 'POST' }).then(() => location.reload())"));
      assert.ok(codes(await form.fill()).includes("page-moved"));

      // When the human then lets the AI fill it, without the choice that sends
      await form.page.evaluate(() => document.forms[0].notice.closest("label").remove());
      form.fields.splice(form.fields.findIndex((field) => field.label === "Notice period"), 1);
      const { done } = await form.aiFills();

      assert.equal(await form.frame.inputValue("[name=city]"), "Springfield");
      assert.ok(codes({ issues: done.gaps ?? [] }).includes("page-moved"), JSON.stringify(done));
      assert.equal(done.filled, false, "the human is not told to submit it");
      await form.close();
    });

    add("an AI that gives up on a form that keeps trying says that it is blocked", async () => {
      // The last answer is for a field that is gone by the time the AI looks.
      const form = await open(NAME + CITY + NOTICE() + WHEN_COMPLETE(false));
      await form.page.evaluate(() => document.forms[0].notice.closest("label").remove());
      const { done } = await form.aiFills();
      assert.equal(form.seen.posts, 0);
      assert.equal(done.reason, "stuck");
      assert.equal(done.filled, false);
      assert.ok(codes({ issues: done.gaps ?? [] }).includes("submit-held"), JSON.stringify(done));
      await form.close();
    });
  }

  add("the AI drive does not hand over a form that keeps trying either", async () => {
    // Given a drive that has typed the last answer
    const form = await open(NAME + CITY + WHEN_COMPLETE(false));
    const run = await takeDrive(form.page);
    for (const [name, text] of [["name", "Jane Doe"], ["city", "Springfield"]]) {
      await form.frame.locator(`[name=${name}]`).evaluate((el) => el.setAttribute("data-co-ref", el.name));
      await executeAction(form.page, form.frame, { action: "type", ref: name, text }, new Set([name]));
    }

    // When it ends, then the block stays on and says so
    await endDrive(form.page, run);
    await form.page.waitForTimeout(900);
    assert.equal(form.seen.posts, 0);
    assert.equal(run.held, true);
    let shown = false;
    assert.equal(await handOver(form.page, async () => { shown = true; }), false);
    assert.equal(shown, false);
    assert.equal(form.seen.posts, 0);
    await form.close();
  });

  for (const [how, submit] of [
    ["form.submit()", (frame) => frame.evaluate(() => document.forms[0].submit())],
    ["form.requestSubmit()", (frame) => frame.evaluate(() => document.forms[0].requestSubmit())],
  ]) {
    add(`after a fill the human's page can submit through ${how}`, async () => {
      const form = await open(NAME + CITY);
      await form.fill();
      await form.humanSubmits(() => submit(form.frame));
      await form.close();
    });
  }

  add("a fill that throws partway takes the block off", async () => {
    const form = await open(NAME + NOTICE() + CITY);
    const last = form.fields.at(-1).id;
    const broken = { ...form.answers, [last]: { toString() { throw new Error("fixture failure"); } } };
    await assert.rejects(fillSession(form.id, broken, form.fields), /fixture failure/);
    assert.equal(await form.frame.inputValue("[name=name]"), "Jane Doe", "it had started");
    await form.humanSubmits();
    await form.close();
  });

  add("a fill that could not do every field takes the block off", async () => {
    const form = await open(NAME + CITY);
    await form.page.evaluate(() => { document.forms[0].city.disabled = true; });
    const result = await form.fill();
    assert.deepEqual(result.steps.map((step) => step.ok), [true, false]);
    await form.humanSubmits();
    await form.close();
  });

  add("a page that cannot be blocked is not filled", async () => {
    const form = await open(NAME + NOTICE("this.form.submit()") + "<script>Object.freeze(HTMLFormElement.prototype)</script>");
    const result = await form.fill();
    assert.equal(form.seen.posts, 0);
    assert.ok(result.steps.length > 0 && result.steps.every((step) => !step.ok));
    assert.equal(await form.frame.inputValue("[name=name]"), "");
    assert.ok(codes(result).includes("submit-unblockable"));
    await form.humanSubmits();
    await form.close();
  });

  add("a page that stops being blockable partway is not said to be unfilled", async () => {
    const form = await open(NAME + NOTICE("Object.freeze(HTMLFormElement.prototype)") + CITY);
    const result = await form.fill();
    assert.equal(await form.frame.inputValue("[name=name]"), "Jane Doe", "it had started");
    assert.equal(await form.frame.inputValue("[name=city]"), "");
    const issue = result.issues.find((one) => one.code === "submit-unblockable");
    assert.ok(issue, JSON.stringify(codes(result)));
    assert.doesNotMatch(issue.message, /did not fill/);
    await form.humanSubmits();
    await form.close();
  });

  add("a later fill that stops early still says that the page moved", async () => {
    const form = await open(NAME + NOTICE("location.reload()"));
    assert.ok(codes(await form.fill()).includes("page-moved"));
    await form.page.evaluate(() => document.forms[0].notice.removeAttribute("onchange"));

    // When something else takes the page from the next fill
    const filling = form.post();
    await form.page.waitForFunction(() => document.forms[0].name.value, null, SLOW);
    await takeDrive(form.page).then((run) => endDrive(form.page, run));
    assert.deepEqual(codes(await filling).sort(), ["fill-ended", "page-moved"]);

    // And when the page asks for a password by the one after that
    await form.page.evaluate(() => document.forms[0].insertAdjacentHTML("beforeend", `<input type="password">`));
    const walled = await form.fill();
    assert.deepEqual(codes(walled).sort(), ["login-wall", "page-moved"]);
    assert.equal(walled.navigated, true);
    await form.close();
  });

  add("a later fill on a page that moved still says when that page cannot be blocked", async () => {
    const form = await open(NAME + NOTICE("location.reload()"));
    assert.ok(codes(await form.fill()).includes("page-moved"));
    await form.page.evaluate(() => Object.freeze(HTMLFormElement.prototype));
    const again = await form.post();
    assert.ok(codes(again).includes("page-moved"));
    assert.ok(codes(again).includes("submit-unblockable"), JSON.stringify(codes(again)));
    assert.equal(again.handedOff, false);
    await form.close();
  });

  for (const [how, script] of [
    ["to another address", "location.href = '/next'"],
    ["to the same address", "location.reload()"],
  ]) {
    add(`a page that moves ${how} may already have been sent, and the result says so`, async () => {
      const form = await open(NAME + NOTICE(script));
      const result = await form.fill();
      assert.equal(result.navigated, true);
      const moved = result.issues.find((issue) => issue.code === "page-moved");
      assert.match(moved?.message ?? "", /may already have been sent/);

      // Pressing Fill again, on a page that now stays put, does not take that back.
      await form.page.evaluate(() => document.forms[0].notice.removeAttribute("onchange"));
      const again = await form.post();
      assert.equal(again.navigated, true);
      assert.ok(codes(again).includes("page-moved"));
      assert.ok(again.steps.every((step) => step.ok));
      assert.equal(again.handedOff, true);
      await form.close();
    });
  }

  add("a form the human reloaded between two fills is filled again with no warning", async () => {
    const form = await open(NAME + NOTICE());
    await form.post();
    await form.page.reload();
    const again = await form.post();
    assert.deepEqual(again.issues, []);
    assert.ok(again.steps.every((step) => step.ok));
    await form.close();
  });

  add("a form that only changes its address is still read back", async () => {
    const form = await open(NAME + NOTICE("history.pushState(null, '', '/step-2'); this.form.name.value = ''"));
    const result = await form.fill();
    assert.equal(result.navigated, true);
    assert.deepEqual(codes(result).sort(), ["fill-mismatch", "page-moved"]);
    await form.humanSubmits();
    await form.close();
  });

  add("an ordinary form is filled with no warning", async () => {
    const form = await open(NAME + NOTICE() + CITY);
    const result = await form.post();
    assert.deepEqual(result.issues, []);
    assert.equal(result.navigated, false);
    assert.equal(result.handedOff, true);
    assert.equal(form.seen.posts, 0);
    await form.humanSubmits();
    await form.close();
  });

  add("a menu whose options are buttons without a type is still picked from", async () => {
    // Such a button submits its form unless the page stops it, as this one does.
    const form = await open(`${NAME}<label>Team <input name="team" role="combobox"></label>
      <div class="select__menu"><button role="option" onclick="event.preventDefault(); this.dataset.picked = 'yes'">Platform</button></div>`);
    const result = await form.fill();
    assert.equal(await form.frame.getAttribute("[role=option]", "data-picked"), "yes");
    assert.ok(!codes(result).includes("submit-stopped"));
    await form.close();
  });

  add("a menu that is itself a button without a type still opens", async () => {
    const form = await open(`${NAME}<button id="menu" role="combobox" onclick="event.preventDefault(); this.dataset.opened = 'yes'">Team</button>`);
    await form.page.evaluate(armSubmitBlock, null);
    await form.page.click("#menu", SLOW);
    assert.equal(await form.frame.getAttribute("#menu", "data-opened"), "yes");
    assert.equal(form.seen.posts, 0);
    await form.close();
  });

  add("the same button in a menu that does not stop it cannot send the form", async () => {
    const form = await open(`${NAME}<label>Team <input name="team" role="combobox"></label>
      <div class="select__menu"><button role="option">Platform</button></div>`);
    const result = await form.fill();
    assert.equal(form.seen.posts, 0);
    assert.ok(codes(result).includes("submit-stopped"));
    await form.close();
  });

  add("a drive that takes the page from a fill also unblocks the iframe the fill was in", async () => {
    const form = await open(NAME + CITY, { framed: true });
    const filling = form.fill();
    await form.started;
    const run = await takeDrive(form.page);
    assert.ok(codes(await filling).includes("fill-ended"));
    await endDrive(form.page, run);
    await form.humanSubmits();
    await form.close();
  });

  add("a form in a shadow root cannot be sent by its own button during a fill", async () => {
    const form = await open(NAME);
    await form.page.evaluate(() => {
      const host = document.body.appendChild(document.createElement("div"));
      host.attachShadow({ mode: "open" }).innerHTML = `<form method="post" action="/sent"><button id="inner">Pick</button></form>`;
    });
    await form.page.evaluate(armSubmitBlock, null);
    await form.page.click("#inner");
    await form.page.waitForTimeout(300);
    assert.equal(form.seen.posts, 0);
    await form.close();
  });

  add("a second fill takes the page from the first, which stops and does not unblock it", async () => {
    const form = await open(NAME + CITY + NOTICE("setTimeout(() => this.form.requestSubmit(), 1200)"));
    const first = form.post();
    await form.started;
    const [one, two] = await Promise.all([first, form.post()]);
    assert.equal(form.seen.posts, 0);
    assert.equal(one.handedOff, false);
    assert.ok(codes(one).includes("fill-ended"));
    assert.equal(two.handedOff, true);
    await form.humanSubmits();
    await form.close();
  });

  await Promise.all(cases);
});
