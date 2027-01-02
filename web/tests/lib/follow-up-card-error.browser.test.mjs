// Optional live regression: use the disposable pipeline-status fixture and a
// localhost server, then set FOLLOW_UP_CARD_TEST_URL and FOLLOW_UP_CARD_TEST_ROOT.
//
// When logging a follow-up from Today failed, the card put the reason inside its
// button: cut off on a wide screen, and replaced by "Retry" on a phone. Whether to
// try again depends on that reason, so all of it has to be readable.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.FOLLOW_UP_CARD_TEST_URL;
const root = process.env.FOLLOW_UP_CARD_TEST_ROOT;

const LONG = "Saving failed: no space left on device. Part of this row may already be in the follow-up log, so check the end of it before you log this follow-up again.";
// Nowhere to break: Chrome wraps at spaces and hyphens by itself.
const LONG_PATH = `EACCES: permission denied, open '/fixture/${"folder_with_no_break/".repeat(5)}follow_ups.md'`;
const FAILURES = [
  { name: "a long reason from the server", answer: { status: 500, json: { error: LONG } }, shows: LONG },
  { name: "a reason with a long file path", answer: { status: 500, json: { error: LONG_PATH } }, shows: LONG_PATH },
  { name: "an answer without a reason", answer: { status: 502, body: "" }, shows: "HTTP 502" },
  { name: "an empty reason", answer: { status: 500, json: { error: "" } }, shows: "Could not log the follow-up." },
  { name: "no answer at all", answer: null, shows: "Could not log the follow-up." },
];

test("a follow-up that could not be logged shows the whole reason on its card", {
  skip: liveServerSkip("FOLLOW_UP_CARD_TEST_URL", "FOLLOW_UP_CARD_TEST_ROOT"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const log = path.join(root, "data", "follow-ups.md");
  assert.equal(fs.existsSync(log), false);

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const isLog = (u) => u.pathname === "/api/followups/log";

  for (const [screen, width] of [["a wide screen", 1280], ["a phone", 375]]) {
    await t.test(`on ${screen}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      t.after(() => page.close());
      page.setDefaultTimeout(15_000);
      let answer;
      await page.route(isLog, (route) => (answer ? route.fulfill(answer) : route.abort()));
      await page.goto(origin.origin);
      // The innermost element that holds both the company and Snooze is the card.
      const card = page.locator("div")
        .filter({ has: page.getByText("Fixture Beta", { exact: true }) })
        .filter({ has: page.getByRole("button", { name: "Snooze", exact: true }) })
        .filter({ visible: true })
        .last();
      const reason = card.getByRole("alert");
      let button = card.getByRole("button", { name: width < 640 ? "Followed up" : "Mark followed up", exact: true });

      for (const failure of FAILURES) {
        await t.test(failure.name, async () => {
          answer = failure.answer;
          await button.click();
          button = card.getByRole("button", { name: "Retry", exact: true });
          await reason.filter({ hasText: failure.shows }).waitFor();
          assert.equal(await reason.innerText(), failure.shows);
          const cut = await reason.evaluate((el) => {
            const text = document.createRange();
            text.selectNodeContents(el);
            const inner = text.getBoundingClientRect();
            const outer = el.parentElement.getBoundingClientRect();
            return el.scrollWidth > el.clientWidth || inner.left < outer.left || inner.right > outer.right || inner.bottom > outer.bottom;
          });
          assert.equal(cut, false, "the whole reason fits inside the card");
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "the page does not scroll sideways");
          assert.equal(await button.isEnabled(), true);
          assert.equal(await button.getAttribute("aria-describedby"), await reason.getAttribute("id"));
        });
      }
    });
  }

  await t.test("Retry logs it once and takes the card away", async (t) => {
    const page = await browser.newPage({ viewport: { width: 375, height: 900 } });
    t.after(() => page.close());
    page.setDefaultTimeout(15_000);
    await page.route(isLog, (route) => route.fulfill(FAILURES[0].answer), { times: 1 });
    await page.goto(origin.origin);
    const visible = (locator) => locator.filter({ visible: true });
    await visible(page.getByRole("button", { name: "Followed up", exact: true })).click();
    const retry = visible(page.getByRole("button", { name: "Retry", exact: true }));
    await retry.waitFor();
    assert.equal(fs.existsSync(log), false);
    // Retry's label changes as soon as saving starts, so wait for the answer.
    const answered = page.waitForResponse((response) => isLog(new URL(response.url())));
    await retry.click();
    assert.equal((await answered).status(), 200);
    // Today loads its follow-ups again, and this one is not due any more.
    await visible(page.getByRole("heading", { name: "Upcoming", exact: true })).waitFor();
    assert.equal(await visible(page.getByRole("button", { name: "Snooze", exact: true })).count(), 0);
    assert.equal(await visible(page.getByText(LONG)).count(), 0);
    const rows = fs.readFileSync(log, "utf8").split("\n").filter((line) => line.includes("Fixture Beta"));
    assert.equal(rows.length, 1);
    assert.match(rows[0], /^\| 1 \| 12 \|/);
  });
});
