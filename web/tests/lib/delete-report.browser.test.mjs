// Optional Chrome regression: start the local web server against the
// pipeline-status fixture, then
// DELETE_REPORT_TEST_URL=http://127.0.0.1:3000 DELETE_REPORT_TEST_ROOT=<root>
// node --test this-file.mjs.
//
// #9760: a deleted row's report used to stay on disk with no way to clear the
// orphan warning verify-pipeline then prints on every run. The confirm dialog
// offers to remove it, off by default.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.DELETE_REPORT_TEST_URL;
const root = process.env.DELETE_REPORT_TEST_ROOT;

test("Delete from tracker removes the report when the dialog asks for it", { skip: liveServerSkip("DELETE_REPORT_TEST_URL", "DELETE_REPORT_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const report = path.join(root, "reports", "011-fixture-alpha.md");
  assert.equal(fs.existsSync(report), true, "the fixture row starts with a report on disk");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${origin.origin}/pipeline/11`);
  await page.getByRole("button", { name: "Remove from tracker" }).click();
  await page.getByText(/Permanently remove application #11/).waitFor();

  const box = page.getByRole("checkbox", { name: "Also delete the report file" });
  assert.equal(await box.isChecked(), false, "removing the report is off by default");
  await box.check();
  await page.getByRole("button", { name: "Delete", exact: true }).click();

  await page.waitForURL(/\/pipeline$/);
  assert.equal(fs.existsSync(report), false, "the report file is gone after a delete that asked for it");
  assert.deepEqual(errors, []);
});
