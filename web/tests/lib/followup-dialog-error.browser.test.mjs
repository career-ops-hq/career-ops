// Optional live regression: use the disposable pipeline-status fixture and a
// localhost server, then set FOLLOWUP_DIALOG_ERROR_TEST_URL.
//
// When a follow-up can't be saved, both dialogs show the server's reason. A long
// file path in it may have no place to break, and its end was outside the dialog.
// Every save is intercepted, so nothing is written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.FOLLOWUP_DIALOG_ERROR_TEST_URL;

// No spaces or hyphens in the path: Chrome wraps at those by itself.
const REASON = `EACCES: permission denied, open '/fixture/${"folder_with_no_break/".repeat(4)}follow_ups.md'`;
const DIALOGS = [
  { name: "Log follow-up", open: "Log follow-up for Fixture Beta", save: "Log follow-up", api: "/api/followups/log" },
  { name: "Pin next follow-up", open: "Next date for Fixture Beta", save: "Pin date", api: "/api/followups/override" },
];

test("a follow-up dialog shows and announces the whole reason a save failed", {
  skip: liveServerSkip("FOLLOWUP_DIALOG_ERROR_TEST_URL"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  for (const { name, open, save, api } of DIALOGS) {
    await t.test(name, async (t) => {
      const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
      t.after(() => page.close());
      page.setDefaultTimeout(15_000);
      await page.route((u) => u.pathname === api, (route) => route.fulfill({ status: 500, json: { error: REASON } }));
      await page.goto(`${origin.origin}/followups`);
      await page.getByRole("button", { name: open, exact: true }).filter({ visible: true }).click();
      const dialog = page.getByRole("dialog", { name });
      await dialog.getByRole("button", { name: save, exact: true }).click();
      await dialog.getByText(REASON, { exact: true }).waitFor();

      const { needs, has } = await dialog.evaluate((el) => ({ needs: el.scrollWidth, has: el.clientWidth }));
      assert.ok(needs <= has, `the reason fits in the dialog: needs ${needs} px, has ${has} px`);
      assert.equal(await dialog.getByRole("alert").innerText(), REASON);
    });
  }
});
