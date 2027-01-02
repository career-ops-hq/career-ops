// Intercept every request. No application or candidate data leaves the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { toolRequired } from "../../../tests/required-tools.mjs";
import "../helpers/web-ts-alias-loader.mjs";

const { extractForm } = await import("../../src/lib/apply/extract.ts");
const { fillSession } = await import("../../src/lib/apply/session.ts");

test("Workable address suggestions do not cover the next control or change the address", async (t) => {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (toolRequired("browser")) throw err;
    t.skip(`system Chrome did not launch (${reason})`);
    return;
  }
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(1500);
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `
    <form onsubmit="event.preventDefault(); this.dataset.submitted = 'yes'">
      <label>Address <input name="address" oninput="panel.hidden=false" onblur="panel.hidden=true"></label>
      <div style="position:relative">
        <div id="panel" hidden style="position:absolute;inset:0;z-index:1"
             onmousedown="document.querySelector('input').value='Other address'">Other address</div>
        <label>Schedule <input role="combobox" oninput="choices.hidden=false"></label>
        <div id="choices" class="select__menu" hidden>
          <div role="option" onclick="this.dataset.picked='yes'">Full time</div>
        </div>
      </div>
    </form>` }));
  await page.goto("https://apply.workable.com/example/j/fixture/apply/");
  const frame = page.mainFrame();
  const { fields } = await extractForm(frame);
  const [address, schedule] = fields;
  const id = crypto.randomUUID();
  globalThis.__coApplySessions.set(id, { id, frame, page });
  t.after(() => globalThis.__coApplySessions.delete(id));

  const result = await fillSession(id, { [address.id]: "12 Example Street", [schedule.id]: "Full time" }, fields);
  assert.equal(await page.locator("[name=address]").inputValue(), "12 Example Street");
  assert.equal(await page.locator("[role=option]").getAttribute("data-picked"), "yes");
  assert.equal(await page.locator("form").getAttribute("data-submitted"), null);
  assert.deepEqual(result.steps.map((step) => step.ok), [true, true]);
});
