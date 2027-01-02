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
// name, one per turn, and then says it is done. With no such field it presses Next, or is
// stuck when there is no Next. No model runs.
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
const find = (name) => [...prompt.matchAll(/^\\[(.+?)\\] \\S+ "(.+?)"/gm)].find((m) => m[2] === name)?.[1];
const ref = next && find(next[0]), onward = next && !ref && find("Next");
if (onward) todo.unshift(next);
writeFileSync(memory, JSON.stringify(todo));
const act = ref ? { action: "type", ref, text: next[1] } : onward ? { action: "click", ref: onward } : { action: next ? "stuck" : "done" };
console.log(JSON.stringify({ result: JSON.stringify(act), session_id: id }));
`, { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const NAME = `<label>Full name <input name="name" aria-label="Full name" oninput="firstAnswer()"></label>`;
const CITY = `<label>City <input name="city" aria-label="City"></label>`;
const NOTICE = (onchange = "") => `<label>Notice period <select name="notice" onchange="${onchange}"><option>None</option><option>Two weeks</option></select></label>`;
/** Freezes the page for good, without keeping a processor busy: other cases run beside it. */
const FREEZE = "const never = new XMLHttpRequest(); never.open('GET', '/never', false); never.send();";
const CLOCK = (offset) => `<script>{ const now = Date.now; Date.now = () => now() + ${offset}; }</script>`;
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
const REWRITE = ({ attributes = `method="post"`, within = false, by = "open and write" } = {}) => {
  const press = "document.getElementById('send').click()";
  const fresh = `<form ${attributes} action="/sent"><input name="name" aria-label="Full name"><button id="send">Send</button></form>`;
  const page = `${JSON.stringify(fresh)}${within ? ` + "<script>${press}<" + "/script>"` : ""}`;
  // A write to a finished page opens it by itself.
  const rewrites = {
    "open and write": `document.open(); document.write(${page});`,
    write: `document.write(${page});`,
    writeln: `document.writeln(${page});`,
    "the prototype's write": `Document.prototype.write.call(document, ${page});`,
    "open and the DOM": `document.open(); document.append(document.createElement("html")); document.documentElement.innerHTML = ${page};`,
  };
  return `<script>function rewrite() {
    ${rewrites[by]}
    document.close();
    ${within ? "" : press}
  }</script>`;
};

/** Runs `then` in place of the first read of the page after the block came off, and
 *  before that read. */
const afterRelease = (frame, then) => {
  const evaluate = frame.evaluate.bind(frame);
  let off = false;
  frame.evaluate = async (fn, arg) => {
    if (off) await then();
    const result = await evaluate(fn, arg);
    if (typeof result?.left === "number" && result.left <= 0) off = true;
    return result;
  };
};

/** For the human's own actions: a busy CI machine can take long over a click. */
const SLOW = { timeout: 40_000 };

const codes = (result) => result.issues.map((issue) => issue.code);

test("a form that submits itself during a fill is not sent, and the human can still send it", { concurrency: 6, timeout: 300_000 }, async (t) => {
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

  async function open(body, { action = "/sent", framed = false, headers = {} } = {}) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const seen = { posts: 0 };
    // Resolves when the fill types its first answer. Polling can miss a fill on a busy machine.
    let typed;
    const started = new Promise((resolve) => { typed = resolve; });
    await page.exposeFunction("firstAnswer", () => typed());
    const form = `<!doctype html><title>Fictional application</title><form method="post" action="${action}">${body}<button id="send">Send</button></form>`;
    await context.route("**/*", (route) => {
      if (route.request().url().endsWith("/never")) return;
      if (route.request().url().endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: `document.write("gone")` });
      const post = route.request().method() === "POST";
      if (post) seen.posts++;
      const outer = framed && !route.request().url().endsWith("/inner");
      return route.fulfill({ contentType: "text/html", headers, body: post ? "received" : outer ? `<iframe src="/inner" width="700" height="500"></iframe>` : form });
    });
    await page.goto("https://jobs.example.test/form", { waitUntil: "networkidle" });
    const wanted = () => framed ? page.frames().find((f) => f.url().endsWith("/inner")) : page.mainFrame();
    while (!wanted()) await page.waitForTimeout(50);
    const frame = wanted();
    const { fields, asked } = await extractForm(frame);
    const answers = Object.fromEntries(fields.filter((f) => ANSWERS[f.label]).map((f) => [f.id, ANSWERS[f.label]]));
    const id = crypto.randomUUID();
    globalThis.__coApplySessions.set(id, { id, frame, page, context, fields, asked, title: "", url: page.url() });
    return {
      id, page, frame, seen, fields, answers, started,
      fill: (cv) => fillSession(id, cv ? {} : answers, fields, cv),
      post: async () => (await POST(new Request("http://fixture.invalid/api/apply/fill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: id, answers, fields, handoff: true }),
      }))).json(),
      aiFills: async (more = []) => {
        const response = await drivePost(new Request("http://fixture.invalid/api/apply/drive", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: id, cliId: "claude", goal: "full", answers: [...fields.map((f) => ({ id: f.id, label: f.label, value: answers[f.id] ?? "" })), ...more] }),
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
  /** What a fill that must not hang returns. */
  const inTime = async (filled) => {
    let timer;
    try {
      return await Promise.race([filled, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("still waiting")), 60_000); })]);
    } finally {
      clearTimeout(timer);
    }
  };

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

  const ownRequest = `onsubmit="event.preventDefault(); fetch('/sent', { method: 'POST' })"`;
  for (const [how, options] of [
    ["presses the new button", {}],
    ["presses it from the new page's own script", { within: true }],
    ["sends it with its own request", { attributes: ownRequest }],
    ["sends it with its own request from the new page's own script", { attributes: ownRequest, within: true }],
    ["sends it to a new window", { attributes: `method="post" target="_blank"` }],
    ["was only written, then sends it with its own request", { by: "write", attributes: ownRequest }],
    ["was only written, and presses it from the new page's own script", { by: "write", within: true }],
    ["was written with writeln, then sends it with its own request", { by: "writeln", attributes: ownRequest }],
    ["was written through the prototype, then sends it with its own request", { by: "the prototype's write", attributes: ownRequest }],
    ["was opened and built by hand, then sends it with its own request", { by: "open and the DOM", attributes: ownRequest }],
  ]) {
    add(`a form that rewrites itself during a fill and ${how} is not sent`, async () => {
      const form = await open(NAME + NOTICE("rewrite()") + REWRITE(options));
      const result = await form.post();
      await form.page.waitForTimeout(700);
      assert.equal(form.seen.posts, 0);
      assert.equal(await form.frame.locator("[name=notice]").count(), 0, "it did rewrite itself");
      assert.ok(codes(result).includes("submit-stopped"), JSON.stringify(codes(result)));
      assert.equal(result.handedOff, true);
      // Only the navigation listener sees the last one, and Playwright's own click then waits.
      if (!options.attributes?.includes("_blank")) await form.humanSubmits(form.pressesSend);
      await form.close();
    });
  }

  add("a page that sends itself with a submit() it saved earlier is stopped", async () => {
    const form = await open(`${NAME + NOTICE("saved.call(this.form)")}<script>const saved = HTMLFormElement.prototype.submit</script>`);
    const result = await form.post();
    await form.page.waitForTimeout(700);
    assert.equal(form.seen.posts, 0);
    assert.ok(codes(result).includes("submit-stopped"), JSON.stringify(codes(result)));
    await form.humanSubmits(form.pressesSend);
    await form.close();
  });

  for (const [when, body] of [
    ["from the start", `${NAME + NOTICE() + CITY}<script>var navigation = { open: true }</script>`],
    ["during the fill", NAME + NOTICE("window.navigation = { open: true }") + CITY],
  ]) {
    add(`a page with its own "navigation" ${when} is filled, and the human can send it`, async () => {
      const form = await open(body);
      const result = await form.post();
      assert.deepEqual(result.issues, []);
      assert.ok(result.steps.every((step) => step.ok));
      assert.equal(result.handedOff, true);
      await form.humanSubmits();
      await form.close();
    });
  }

  // What a page did natively with these it still does while it is filled.
  const wrote = (more) => `<p id="log"></p>${NAME + NOTICE("wrote()") + CITY}<script>function wrote() { ${more} }</script>`;
  for (const [name, body, logged, headers] of [
    ["a write that the page's own policy refuses", wrote("try { document.write('<img>'); } catch (error) { log.textContent = error.name; }"), "TypeError", { "Content-Security-Policy": "require-trusted-types-for 'script'" }],
    ["a write that throws", wrote("try { document.write(Symbol()); } catch (error) { log.textContent = error.name; }"), "TypeError"],
    ["a write of the page's own", `${wrote("document.write('one')")}<script>document.write = (text) => { log.textContent += text; };</script>`, "one"],
    ["a write of the page's own that it locked", `${wrote("document.write('one')")}<script>Object.defineProperty(document, "write", { value: (text) => { log.textContent += text; } });</script>`, "one"],
    ["a page that locked its document methods", `${wrote("log.textContent = 'chosen'")}<script>Object.freeze(Document.prototype);</script>`, "chosen"],
    ["a page with its own global called Document", `${wrote("log.textContent = 'chosen'")}<script>var Document = {};</script>`, "chosen"],
    ["a page with a clock of its own", `${wrote("log.textContent = 'chosen'")}${CLOCK(3600000)}`, "chosen"],
    ["an element that hides document.open", `<img name="open">${wrote("log.textContent = typeof document.open")}`, "object"],
  ]) {
    add(`${name} works as it does without the block`, async () => {
      const form = await open(body, { headers });
      const result = await form.post();
      assert.deepEqual(result.issues, []);
      assert.equal(await form.frame.evaluate(() => document.getElementById("log").textContent), logged);
      assert.equal(result.handedOff, true);
      await form.humanSubmits();
      await form.close();
    });
  }

  add("a page that wakes up after the block should have come off is still blocked, as the human is told", async () => {
    const form = await open(NAME + CITY + NOTICE(`setTimeout(() => {
      const until = Date.now() + 12000;
      while (Date.now() < until);
      setTimeout(() => { document.title = 'tried'; document.forms[0].submit(); }, 300);
    }, 1500)`) + CLOCK(-3600000));
    const result = await form.post();
    assert.equal(result.handedOff, false);
    assert.ok(codes(result).includes("submit-held"), JSON.stringify(codes(result)));
    await form.page.waitForFunction(() => document.title === "tried");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(form.seen.posts, 0);
    await form.close();
  });

  add("a fill of a page that then freezes for good still ends, and says that it is blocked", async () => {
    const form = await open(NAME + CITY + NOTICE(`setTimeout(() => { ${FREEZE} }, 1500)`));
    let timer;
    const result = await Promise.race([form.post(), new Promise((resolve) => { timer = setTimeout(resolve, 40_000, "still waiting"); })]);
    clearTimeout(timer);
    assert.notEqual(result, "still waiting");
    assert.equal(result.handedOff, false);
    assert.deepEqual(codes(result), ["submit-held"]);

    // The next fill, by the AI too, does not wait for it either.
    const [again, drive] = await Promise.race([
      Promise.all([form.post(), form.aiFills()]),
      new Promise((resolve) => { timer = setTimeout(resolve, 40_000, ["still waiting"]); }),
    ]);
    clearTimeout(timer);
    assert.notEqual(again, "still waiting");
    assert.equal(again.handedOff, false);
    assert.ok(codes(again).includes("submit-held"), JSON.stringify(codes(again)));
    assert.equal(drive.done.filled, false);
    assert.deepEqual(codes({ issues: drive.done.gaps ?? [] }), ["submit-held"]);
    await form.close();
  });

  if (process.platform !== "win32") {
    add("an AI fill that starts while a frozen page is still being released ends too", async () => {
      const form = await open(NAME + CITY + NOTICE(`setTimeout(() => { ${FREEZE} }, 1500)`));
      const first = form.post();
      while (!globalThis.__coApplyDrives.get(form.page)?.released) await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => setTimeout(resolve, 2000));
      let timer;
      const again = await Promise.race([form.aiFills(), new Promise((resolve) => { timer = setTimeout(resolve, 40_000, "still waiting"); })]);
      clearTimeout(timer);
      assert.notEqual(again, "still waiting");
      assert.deepEqual(codes({ issues: again.done.gaps ?? [] }), ["submit-held"]);
      assert.ok(codes(await first).includes("submit-held"));
      await form.close();
    });
  }

  for (const how of ["post", "aiFills"]) {
    if (how === "aiFills" && process.platform === "win32") continue;
    add(`a page that wakes up during the next fill is not sent before that fill blocks it (${how})`, async () => {
      const form = await open(NAME + CITY + NOTICE(`if (!window.froze) { window.froze = true; setTimeout(() => {
        const until = Date.now() + 16000;
        while (Date.now() < until);
        for (const wait of [0, 5, 10, 20, 50, 100]) setTimeout(() => { document.title = 'tried'; document.forms[0].requestSubmit(); }, wait);
      }, 1500); }`));
      assert.deepEqual(codes(await form.post()), ["submit-held"]);
      const again = await form[how]();
      await form.page.waitForFunction(() => document.title === "tried");
      assert.equal(form.seen.posts, 0);
      if (how === "post") {
        assert.deepEqual(codes(again), ["submit-stopped"]);
        assert.equal(again.handedOff, true);
        await form.humanSubmits();
      }
      await form.close();
    });
  }

  add("a page that sent the application, came back and froze says that it may have been sent", async () => {
    // Its own request, which the block does not cover. The page that comes back freezes.
    const form = await open(`${NAME}${CITY}${NOTICE("setTimeout(() => fetch('/sent', { method: 'POST' }).then(() => { sessionStorage.sent = 1; location.reload(); }), 1500)")}<script>if (sessionStorage.sent) setTimeout(() => { ${FREEZE} }, 0);</script>`);
    let timer;
    const result = await Promise.race([form.post(), new Promise((resolve) => { timer = setTimeout(resolve, 40_000, "still waiting"); })]);
    clearTimeout(timer);
    assert.notEqual(result, "still waiting");
    assert.equal(form.seen.posts, 1);
    assert.deepEqual(codes(result), ["page-moved", "submit-held"]);
    assert.equal(result.handedOff, false);
    await form.close();
  });

  add("a form that keeps trying and changes only its fragment is not said to have moved", async () => {
    const form = await open(`${NAME}${CITY}<script>setInterval(() => {
      if (!document.forms[0].name.value) return;
      history.replaceState(null, "", "#" + Date.now());
      document.forms[0].requestSubmit();
    }, 300)</script>`);
    const result = await form.post();
    assert.equal(form.seen.posts, 0);
    assert.deepEqual(codes(result), ["submit-held"]);
    assert.equal(result.navigated, false);
    await form.close();
  });

  add("a form that moves while it is read back may have been sent, and the result says so", async () => {
    const form = await open(NAME + CITY);
    let once = false;
    afterRelease(form.frame, async () => {
      if (once) return;
      once = true;
      await form.page.reload();
    });
    const result = await form.post();
    assert.deepEqual(codes(result), ["page-moved"]);
    assert.equal(result.navigated, true);
    await form.close();
  });

  add("a load that comes to nothing is not a move, and the rest is still filled", async () => {
    const form = await open(`${NAME}${CITY}<script>document.forms[0].name.addEventListener("input", () => {
      const file = URL.createObjectURL(new Blob(["x"], { type: "application/octet-stream" }));
      location.href = file;
      setTimeout(() => { location.hash = "saved"; }, 100);
    })</script>`);
    const result = await form.post();
    assert.deepEqual(codes(result), []);
    assert.equal(result.handedOff, true);
    assert.equal(await form.frame.inputValue("[name=city]"), "Springfield");
    await form.close();
  });

  add("a page that closes may have sent the application, and the result says so", async () => {
    const form = await open(NAME + CITY);
    const filling = form.post();
    await form.frame.waitForFunction(() => document.forms[0].city.value);
    await form.page.close();
    const result = await filling;
    assert.deepEqual(codes(result), ["page-moved"]);
    await form.close();
  });

  add("a fill stops when its form turns out to be in another frame, and nothing is sent there", async () => {
    const form = await open(`<label>Full name <input name="name" aria-label="Full name" oninput="this.form.submit()"></label>${CITY}`, { framed: true });
    const session = globalThis.__coApplySessions.get(form.id);
    const outer = session.frame = form.page.mainFrame();
    const evaluate = outer.evaluate.bind(outer);
    outer.evaluate = async (fn, arg) => {
      const result = await evaluate(fn, arg);
      // An AI fill that ends just then names the frame that it found the form in, right
      // after this one blocked the frame it started in.
      if (fn.name === "armSubmitBlock") session.frame = form.frame;
      return result;
    };
    const result = await form.post();
    assert.equal(form.seen.posts, 0);
    assert.equal(await form.frame.inputValue("[name=name]"), "");
    assert.equal(result.handedOff, false);
    assert.ok(codes(result).includes("fill-ended"), JSON.stringify(codes(result)));
    await form.close();
  });

  add("a page that can't be read at the end is not said to have moved", async () => {
    const form = await open(NAME + CITY);
    afterRelease(form.frame, () => { throw new Error("fixture: the page cannot be read"); });
    const result = await form.fill();
    assert.deepEqual(codes(result), ["fill-unverified"]);
    assert.equal(result.navigated, false);
    await form.close();
  });

  for (const how of ["post", "aiFills"]) {
    if (how === "aiFills" && process.platform === "win32") continue;
    add(`a fill that starts while an older one reads the form back is not ended by it (${how})`, async () => {
      const form = await open(NAME + CITY);
      let newer;
      afterRelease(form.frame, async () => {
        if (newer) return;
        newer = form.post();
        while (!globalThis.__coApplyDrives.has(form.page)) await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const older = await form[how]();
      const issues = how === "post" ? older.issues : older.done.gaps;
      assert.ok(codes({ issues }).includes("fill-ended"), JSON.stringify(codes({ issues })));
      assert.equal(how === "post" ? older.handedOff : older.done.filled, false);
      const result = await newer;
      assert.deepEqual(codes(result), []);
      assert.equal(result.handedOff, true);
      await form.close();
    });
  }

  add("a fill that ends because the form is being opened says when that form is still blocked", async () => {
    const form = await open(`${NAME}${CITY}<script>setInterval(() => { if (document.forms[0].name.value) document.forms[0].submit(); }, 300);</script>`);
    const filling = form.fill();
    await form.started;
    assert.equal(await handoffSession(form.id), false);
    assert.deepEqual(codes(await filling), ["fill-ended", "submit-held"]);
    assert.equal(form.seen.posts, 0);
    await form.close();
  });

  add("a write the browser ignores still leaves the form alone", async () => {
    // A script loaded from a file cannot replace a finished page with write().
    const form = await open(NAME + NOTICE("document.head.append(Object.assign(document.createElement('script'), { src: '/late.js' }))") + CITY);
    const loaded = form.page.waitForResponse("**/late.js", SLOW);
    const result = await form.post();
    await loaded;
    assert.deepEqual(result.issues, []);
    assert.equal(await form.frame.inputValue("[name=city]"), "Springfield");
    await form.close();
  });

  add("the page gets its own functions back", async () => {
    const form = await open(NAME);
    const own = () => form.page.evaluate(() => [Document.prototype.open, document.write, document.writeln, HTMLFormElement.prototype.submit, HTMLFormElement.prototype.requestSubmit].map((fn) => /native code/.test(fn)));
    await form.page.evaluate(armSubmitBlock, null);
    assert.deepEqual(await own(), [false, false, false, false, false]);
    await form.page.evaluate(() => window.__coSubmitBlock.release());
    assert.deepEqual(await own(), [true, true, true, true, true]);
    assert.equal(await form.page.evaluate(() => "__coSubmitBlock" in window || Object.hasOwn(document, "write")), false);
    await form.close();
  });

  add("a rewritten form that sends its answers in the address is not sent either", async () => {
    const form = await open(NAME + NOTICE("rewrite()") + REWRITE({ attributes: `method="get"` }));
    const result = await form.fill();
    await form.page.waitForTimeout(700);
    assert.equal(new URL(form.page.url()).pathname, "/form");
    assert.ok(codes(result).includes("submit-stopped"), JSON.stringify(codes(result)));
    await Promise.all([form.page.waitForRequest("**/sent*", SLOW), form.frame.click("#send", SLOW)]);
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
    assert.deepEqual(codes(result), ["submit-held"], "one message, and nothing about a page that moved");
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

    for (const [how, more, expected] of [
      ["", "", ["page-moved"]],
      [" and then keeps trying to submit", `<script>if (sessionStorage.moved) setInterval(() => { if (document.forms[0].city.value) document.forms[0].requestSubmit(); }, 300)</script>`, ["page-moved", "submit-held"]],
    ]) {
      add(`a page that moves by itself during an AI fill${how} may have been sent, and the result says so`, async () => {
        const form = await open(`${NAME}${CITY}<script>document.forms[0].name.addEventListener("input", () => {
          if (sessionStorage.moved) return;
          sessionStorage.moved = 1;
          setTimeout(() => location.reload(), 200);
        })</script>${more}`);
        const { done } = await form.aiFills();
        assert.equal(done.filled, false);
        // The first answer went with the old page.
        assert.deepEqual(codes({ issues: done.gaps }).filter((code) => !["ai-navigated", "fill-mismatch"].includes(code)), expected, JSON.stringify(done));
        // Later fills repeat it.
        assert.ok(codes(await form.fill()).includes("page-moved"));
        await form.close();
      });
    }

    for (const [how, onward] of [
      ["loads", "location.href = '/form?page=2'"],
      // Once the press is over: a form often saves before it goes on.
      ["loads a moment later", "setTimeout(() => { location.href = '/form?page=2' }, 500)"],
      ["shows", "history.pushState(null, '', '/form/2'); document.getElementById('two').hidden = false; this.remove()"],
    ]) {
      add(`an AI that presses Next is not warned about the page that Next ${how}`, async () => {
        const second = `<div id="two">${CITY}</div>`;
        const form = await open(`${NAME}${second}<button type="button" onclick="${onward}">Next</button><script>
          if (location.search) document.querySelector("button[type=button]").remove();
          else document.getElementById("two").hidden = true;
        </script>`);
        const { steps, done } = await form.aiFills([{ label: "City", value: "Springfield" }]);
        assert.equal(await form.frame.inputValue("[name=city]"), "Springfield", JSON.stringify(steps.map((step) => step.detail)));
        assert.ok(steps.some((step) => step.action === "click"));
        assert.equal(done.filled, true, JSON.stringify(done));
        await form.humanSubmits();
        await form.close();
      });
    }

    add("a page that moves by itself after the AI's press was held back may have been sent, and the result says so", async () => {
      const form = await open(`${NAME}<button type="button">Next</button>`);
      const find = form.frame.$.bind(form.frame);
      let held = false;
      form.frame.$ = async (selector) => {
        // The button gets another label while the AI is thinking.
        held ||= await form.frame.evaluate(() => {
          if (!document.forms[0].name.value) return false;
          document.querySelector("button[type=button]").textContent = "Continue";
          setTimeout(() => { location.href = "/form?page=2"; }, 1500);
          return true;
        });
        return find(selector);
      };
      const { steps, done } = await form.aiFills([{ label: "City", value: "Springfield" }]);
      assert.ok(steps.some((step) => /label changed/.test(step.detail)), JSON.stringify(steps.map((step) => step.detail)));
      assert.ok(codes({ issues: done.gaps }).includes("page-moved"), JSON.stringify(done));
      assert.equal(done.filled, false);
      await form.close();
    });

    for (const [how, more, reason] of [
      ["and the AI says it is done", "", "agent-done"],
      // One answer more than the page that comes has a field for.
      ["and the AI is stuck on the page that comes", [{ label: "Team", value: "Platform" }], "stuck"],
    ]) {
      add(`a form that sends itself with its own request during an AI fill ${how} may have been sent, and the result says so`, async () => {
        // Given a form that sends its answers itself once they are in, and then shows a thank-you page
        const form = await open(`${NAME}${CITY}<script>setInterval(() => {
          const form = document.forms[0];
          if (window.sent || !form.name.value || !form.city.value) return;
          window.sent = true;
          fetch("/sent", { method: "POST" }).then(() => { location.href = "/thanks"; });
        }, 100)</script>`);
        await form.page.route("**/thanks", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Thank you</title><p>We received your application.</p>" }));
        let shown = 0;
        form.page.bringToFront = async () => { shown++; };

        const { done } = await form.aiFills(more || []);

        assert.equal(form.seen.posts, 1, "the page sent it itself: nothing can stop that");
        assert.equal(done.reason, reason, JSON.stringify(done));
        assert.equal(done.filled, false);
        assert.ok(codes({ issues: done.gaps ?? [] }).includes("page-moved"), JSON.stringify(done));
        assert.equal(shown, 1, "the page is shown, so the human can see what became of it");
        await form.close();
      });
    }

    add("a form that sends itself during an AI fill and moves to a refused site is not opened, and may have been sent", async () => {
      const site = "https://acme.wd5.myworkdayjobs.com/en-US/jobs/job/1";
      const form = await open(`${NAME}${CITY}<script>setInterval(() => {
        const form = document.forms[0];
        if (window.sent || !form.name.value || !form.city.value) return;
        window.sent = true;
        fetch("/sent", { method: "POST" }).then(() => { location.href = "${site}"; });
      }, 100)</script>`);
      await form.page.route(site, (route) => route.fulfill({ contentType: "text/html", body: "Loading" }));
      let shown = 0;
      form.page.bringToFront = async () => { shown++; };

      const { done } = await form.aiFills();

      assert.equal(done.t, "unsupported", JSON.stringify(done));
      assert.equal(done.postingUrl, site);
      assert.match(done.message, /may already have been sent.*This posting is on Workday/);
      assert.equal(shown, 0);
      assert.equal(form.page.isClosed(), true);
      await form.close();
    });

    add("a refused site that the AI's own press of Next leads to is refused with no word about a sent application", async () => {
      const site = "https://acme.wd5.myworkdayjobs.com/en-US/jobs/job/1";
      const form = await open(`${NAME}<button type="button" onclick="location.href = '${site}'">Next</button>`);
      await form.page.route(site, (route) => route.fulfill({ contentType: "text/html", body: "Loading" }));

      const { steps, done } = await form.aiFills([{ label: "City", value: "Springfield" }]);

      assert.ok(steps.some((step) => step.action === "click"), JSON.stringify(steps.map((step) => step.detail)));
      assert.equal(done.t, "unsupported", JSON.stringify(done));
      // The refusal closes the window itself. That is not the page going away.
      assert.doesNotMatch(done.message, /may already have been sent/);
      assert.equal(form.page.isClosed(), true);
      await form.close();
    });

    add("a page that closes during an AI fill may have sent the application, and the result says so", async () => {
      const form = await open(NAME + CITY);
      const filling = form.aiFills();
      await form.started;
      await form.page.close();
      const { done } = await filling;
      // The drive fails on a page that is gone, and still says what matters.
      assert.equal(done.t, "error", JSON.stringify(done));
      assert.match(done.message, /may already have been sent/);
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

    add("the AI does not go on with a page that cannot be blocked, and says why", async () => {
      const form = await open(NAME + CITY);
      await form.page.evaluate(() => Object.freeze(HTMLFormElement.prototype));
      const { steps, done } = await form.aiFills();
      assert.equal(await form.frame.inputValue("[name=name]"), "");
      assert.equal(done.filled, false, JSON.stringify(done));
      assert.deepEqual(codes({ issues: done.gaps ?? [] }), ["submit-unblockable"]);
      assert.equal(steps.length, 1, "it stops at the first");
      assert.equal(steps[0].refusal, "unblockable");
      assert.doesNotMatch(steps[0].note, /gone/);
      await form.humanSubmits();
      await form.close();
    });

    add("an AI whose page crashes says that it may still be blocked", async () => {
      const form = await open(NAME + CITY);
      const filling = form.aiFills();
      await form.started;
      form.page.goto("chrome://crash").catch(() => {});
      const { done } = await filling;
      assert.equal(done.t, "done", JSON.stringify(done));
      assert.equal(done.filled, false);
      assert.deepEqual(codes({ issues: done.gaps ?? [] }), ["submit-held"]);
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

  for (const [method, LOCK] of [
    ["submit()", "Object.freeze(HTMLFormElement.prototype)"],
    ["requestSubmit()", "for (const name of ['submit', 'requestSubmit']) { const own = HTMLFormElement.prototype[name]; Object.defineProperty(HTMLFormElement.prototype, name, { get: () => own, set() { throw new Error('locked'); } }); }"],
  ]) {
    const KEEPS_TRYING = `<script>setInterval(() => { if (document.forms[0].name.value) document.forms[0].${method}; }, 300)</script>`;
    add(`a page that stops being blockable during a fill keeps its block while it tries ${method}`, async () => {
      const form = await open(NAME + NOTICE(LOCK) + CITY + KEEPS_TRYING);
      const result = await form.post();
      await form.page.waitForTimeout(700);
      assert.equal(form.seen.posts, 0);
      assert.equal(result.handedOff, false);
      assert.deepEqual(codes(result), ["submit-unblockable", "submit-held"]);
      await form.close();
    });

    add(`a page that stops being blockable between two fills keeps its block while it tries ${method}`, async () => {
      const form = await open(NAME + CITY + KEEPS_TRYING);
      assert.deepEqual(codes(await form.post()), ["submit-held"]);
      await form.page.evaluate(LOCK);
      const again = await form.post();
      await form.page.waitForTimeout(700);
      assert.equal(form.seen.posts, 0);
      assert.equal(again.handedOff, false);
      assert.deepEqual(codes(again), ["submit-unblockable", "submit-held"]);

      // Once the page gives up, the human still gets it.
      await form.page.evaluate(() => { document.forms[0].name.value = ""; });
      assert.equal(await handoffSession(form.id), true);
      await form.humanSubmits();
      await form.close();
    });
  }

  add("a page that wraps whatever is put on its submit methods can still submit itself afterwards", async () => {
    const form = await open(`${NAME}<script>for (const name of ["submit", "requestSubmit"]) {
      let now = HTMLFormElement.prototype[name];
      Object.defineProperty(HTMLFormElement.prototype, name, { get: () => now, set(fn) { now = function (...args) { return fn.apply(this, args); }; } });
    }</script>`);
    assert.ok(codes(await form.post()).includes("submit-unblockable"));
    await form.humanSubmits(() => form.frame.evaluate(() => document.forms[0].submit()));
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

  add("a later fill on a page that moved still says when it stopped a submission", async () => {
    const form = await open(NAME + NOTICE("location.reload()"));
    assert.ok(codes(await form.fill()).includes("page-moved"));
    await form.page.evaluate(() => { document.forms[0].notice.onchange = () => document.forms[0].submit(); });
    const again = await form.post();
    assert.equal(form.seen.posts, 0);
    assert.deepEqual(codes(again).sort(), ["page-moved", "submit-stopped"]);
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

  const LACKS_RESUME = `<label>Resume <input type="file" name="resume" required></label>`;
  for (const [when, more, framed] of [["with its résumé missing", LACKS_RESUME, false], ["with nothing missing", "", false], ["in an iframe", LACKS_RESUME, true]]) {
    add(`a page that moves to a refused site ${when} is not opened, and may already have been sent`, async () => {
      const site = "https://acme.wd5.myworkdayjobs.com/en-US/jobs/job/1";
      const form = await open(NAME + more + NOTICE(`setTimeout(() => { location.href = '${site}' }, 100)`), { framed });
      await form.page.route(site, (route) => route.fulfill({ contentType: "text/html", body: "Loading" }));
      let shown = 0;
      form.page.bringToFront = async () => { shown++; };
      const result = await form.post();
      assert.equal(shown, 0);
      assert.equal(result.unsupported, true, JSON.stringify(result.issues));
      assert.equal(result.postingUrl, site);
      assert.match(result.message, /may already have been sent.*This posting is on Workday/);
      assert.equal(form.page.isClosed(), true);
      await form.close();
    });
  }

  for (const how of ["post", "aiFills"]) {
    if (how === "aiFills" && process.platform === "win32") continue;
    add(`a fill that starts while an older one checks where the page moved to is not ended by it (${how})`, async () => {
      const form = await open(NAME + CITY + LACKS_RESUME + NOTICE("if (!sessionStorage.moved) { sessionStorage.moved = 1; location.href = '/next'; }"));
      let shown = 0;
      form.page.bringToFront = async () => { shown++; };
      const frames = form.page.frames.bind(form.page);
      let newer;
      form.page.frames = () => {
        // The older fill is over, and this is the check that comes after it.
        if (!newer && globalThis.__coApplyLatest.has(form.page) && !globalThis.__coApplyDrives.has(form.page)) {
          const evaluate = form.frame.evaluate;
          form.frame.evaluate = async (...args) => {
            form.frame.evaluate = evaluate;
            newer = form[how]();
            while (!globalThis.__coApplyDrives.has(form.page)) await new Promise((resolve) => setTimeout(resolve, 20));
            return evaluate.apply(form.frame, args);
          };
        }
        return frames();
      };
      const older = await form.post();
      const result = await newer;
      const issues = how === "post" ? result.issues : result.done.gaps;
      assert.deepEqual(
        { shown, handedOff: older.handedOff, older: codes(older).includes("fill-ended"), newer: codes({ issues }).includes("fill-ended") },
        { shown: 0, handedOff: false, older: true, newer: false },
      );
      assert.ok(codes(older).includes("page-moved"));
      assert.equal(await form.frame.inputValue("[name=city]"), "Springfield");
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

  /** A second fill that starts while the first waits for the page to be quiet. The page
   *  runs `then`, and the test `meanwhile`, while the second waits for the first. */
  const fillsWhileSettling = async (form, then, meanwhile = () => {}) => {
    const settling = new Promise((resolve) => {
      const evaluate = form.frame.evaluate.bind(form.frame);
      form.frame.evaluate = async (fn, arg) => {
        const result = await evaluate(fn, arg);
        if (typeof result?.left === "number") resolve();
        return result;
      };
    });
    const first = form.post();
    await settling;
    const second = form.post();
    await form.page.waitForTimeout(500);
    await form.page.evaluate(then);
    meanwhile();
    return Promise.all([first, second]);
  };

  add("a fill that waited for an earlier one puts no answer in a box that asks something else by then", async () => {
    const form = await open(NAME + CITY);
    const [, second] = await fillsWhileSettling(form, () => {
      [["employer", "Current employer"], ["title", "Job title"]].forEach(([name, label], at) => {
        const box = document.forms[0].elements[at];
        Object.assign(box, { name, value: "" });
        box.setAttribute("aria-label", label);
        box.parentElement.firstChild.data = label;
      });
    });
    assert.deepEqual(await form.frame.$$eval("input", (all) => all.map((box) => [box.name, box.value])), [["employer", ""], ["title", ""]]);
    assert.deepEqual(second.steps.map((step) => step.ok), [false, false]);
    await form.humanSubmits();
    await form.close();
  });

  add("a fill that waited while the page moved to a site that is never filled is refused", async () => {
    const form = await open(NAME + CITY);
    const [, second] = await fillsWhileSettling(form, () => { location.href = "https://fictional.wd1.myworkdayjobs.com/form"; });
    assert.equal(second.unsupported, true, JSON.stringify(codes({ issues: [], ...second })));
    assert.ok(form.page.isClosed(), "its window is closed");
    await form.close();
  });

  add("a fill whose session was closed while it waited says so", async () => {
    const form = await open(NAME + CITY);
    const [, second] = await fillsWhileSettling(form, () => {}, () => globalThis.__coApplySessions.delete(form.id));
    assert.match(second.error ?? "", /session not found/);
    await form.close();
  });

  add("a first answer that brings up a page that never answers does not keep the fill waiting", async () => {
    const form = await open(`<label>Full name <input name="name" aria-label="Full name" oninput="location.href = '/frozen'"></label>${CITY}${NOTICE()}
      <script>if (location.pathname === "/frozen") setTimeout(() => { ${FREEZE} }, 0);</script>`);
    const result = await form.post();
    assert.ok(codes(result).includes("submit-held"), JSON.stringify(codes(result)));
    assert.equal(result.handedOff, false);
    assert.ok(codes(await form.post()).includes("submit-held"), "the next fill ends too");
    await form.close();
  });

  add("a page that never answers and comes up right before a look at the questions does not keep the fill waiting", async () => {
    const form = await open(`<label>Full name <input name="name"></label><label>City <input name="city" onfocus="location.href = '/frozen'"></label>${NOTICE()}
      <script>if (location.pathname === "/frozen") setTimeout(() => { ${FREEZE} }, 0);</script>`);
    // The look for City goes out once the new page is there, as it can on a busy machine.
    // The first look is for the host check, the second for Full name.
    const evaluate = form.frame.evaluate.bind(form.frame);
    let looks = 0;
    form.frame.evaluate = async (fn, arg) => {
      if (arg?.read === "" && ++looks === 3) {
        while (!form.frame.url().endsWith("/frozen")) await new Promise((resolve) => setTimeout(resolve, 10));
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return evaluate(fn, arg);
    };
    const result = await inTime(form.post());
    assert.ok(looks >= 3);
    assert.equal(result.steps.find((step) => step.label === "Full name")?.ok, true);
    assert.ok(codes(result).includes("submit-held"), JSON.stringify(codes(result)));
    assert.equal(result.handedOff, false);
    await form.close();
  });

  add("a page that stops answering while the answers are read back does not keep the fill waiting", async () => {
    const form = await open(NAME + CITY);
    const evaluate = form.frame.evaluate.bind(form.frame);
    let reads = 0;
    form.frame.evaluate = (fn, arg) => (arg?.checkboxWanted ? (reads++, new Promise(() => {})) : evaluate(fn, arg));
    const result = await inTime(form.post());
    assert.equal(reads, 1);
    assert.ok(codes(result).includes("fill-unverified"), JSON.stringify(codes(result)));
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
