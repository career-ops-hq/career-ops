// #9296: the server lists supported CLIs even when it finds no executables.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

test("Config offers install links before the first CLI and preserves installed choices", {
  skip: liveServerSkip("CONFIG_CLI_TEST_URL"), timeout: 60_000,
}, async (t) => {
  const url = new URL("/config", process.env.CONFIG_CLI_TEST_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const clis = ["alpha", "beta"].map(id => ({
    id, name: id, run: id, installed: false, path: null, url: "https://example.org/" + id,
  }));
  await page.route("**/api/clis", route => route.fulfill({ json: { clis } }));
  const links = page.getByRole("link", { name: "Install", exact: true });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("career-ops:config"))?.cliId);
  await page.goto(url.href);
  await page.getByRole("link", { name: "Get one free" }).waitFor();
  assert.deepEqual(await links.evaluateAll(items => items.map(a => a.href)), clis.map(c => c.url));
  assert.equal(await page.getByRole("button", { name: /alpha/ }).isDisabled(), true);
  assert.equal(await saved(), undefined);

  clis[0].installed = true;
  await page.reload();
  await page.getByRole("button", { name: /alpha/, pressed: true }).waitFor();
  assert.equal(await links.count(), 1);
  assert.equal(await links.getAttribute("href"), clis[1].url);

  clis[1].installed = true;
  await page.reload();
  await page.getByRole("button", { name: /beta/, pressed: false }).click();
  await page.getByRole("button", { name: "Save config" }).click();
  assert.equal(await saved(), "beta");
  assert.equal(await links.count(), 0);

  await page.route("**/api/clis", route => route.abort());
  await page.reload();
  await page.getByRole("alert").filter({ hasText: /check.*CLI/i }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Get one free" }).count(), 0);
  assert.equal(await saved(), "beta");
});
