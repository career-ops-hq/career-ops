// Live-browser check for the Pipeline's commute column and filter (#8452),
// on disposable data only. Generate a root with
// node tests/fixtures/pipeline-commute.mjs, start the web server with
// CAREER_OPS_ROOT set to it, then set PIPELINE_COMMUTE_TEST_URL and
// PIPELINE_COMMUTE_TEST_ROOT. tests/browser-suites.mjs does all of that.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PIPELINE_COMMUTE_TEST_URL;
const root = process.env.PIPELINE_COMMUTE_TEST_ROOT;
const skip = liveServerSkip("PIPELINE_COMMUTE_TEST_URL", "PIPELINE_COMMUTE_TEST_ROOT");

const ALL_ROWS = ["21", "22", "23", "24", "25", "26", "27"];

async function openBrowser(t) {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  // Resolve both sides: a symlinked TMPDIR (/tmp → /private/tmp on macOS) must not look like an escape.
  const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".commute-fixture"), "utf8").trim(), "fictional-only");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const rows = page.locator("tbody:not([hidden]) tr[data-application-key]");
  /** Row numbers shown, in table order. */
  const shown = async () => (await rows.locator("td:nth-child(2)").allInnerTexts()).map((text) => text.trim().replace(/^#/, ""));
  async function until(check, label) {
    const start = Date.now();
    let last;
    while (!(last = await check())) {
      if (Date.now() - start > 15_000) assert.fail(`UI did not reach ${label}`);
      await page.waitForTimeout(50);
    }
    return last;
  }
  const showsRows = (expected) => until(async () => JSON.stringify([...(await shown())].sort()) === JSON.stringify([...expected].sort()), `rows ${expected.join(",")}`);
  const param = (name) => new URL(page.url()).searchParams.get(name);
  return { origin, page, errors, rows, shown, until, showsRows, param };
}

test("drive times show per row and the max-commute filter keeps its state in the URL", { skip, timeout: 180_000 }, async (t) => {
  const { origin, page, errors, rows, shown, until, showsRows, param } = await openBrowser(t);
  const commuteOf = (n) => rows.filter({ has: page.getByRole("link", { name: `#${n}`, exact: true }) }).locator("td[data-commute]").innerText();

  await page.goto(`${origin.origin}/pipeline?tab=ALL`);
  await showsRows(ALL_ROWS);
  await page.getByRole("columnheader", { name: "commute" }).waitFor();
  // At 1440px every fixed-width column keeps room; a mismatched width squeezed company, role, or resume to 0.
  const widths = await page.$$eval("table[aria-label] thead th", (ths) => ths.map((th) => [th.textContent.trim(), Math.round(th.getBoundingClientRect().width)]));
  assert.deepEqual(widths.filter(([, width]) => width < 40), [], "no column is squeezed away");
  assert.equal(await commuteOf("21"), "25 min");
  assert.equal(await commuteOf("22"), "45 min");
  assert.equal(await commuteOf("23"), "46 min");
  assert.equal(await commuteOf("24"), "Remote");
  assert.equal(await commuteOf("25"), "", "precision unknown stays blank");
  assert.equal(await commuteOf("26"), "", "a row computed for another place stays blank");
  assert.equal(await commuteOf("27"), "", "no row for this posting stays blank");

  const max = page.getByRole("combobox", { name: "Maximum commute" });
  const remote = page.getByRole("checkbox", { name: "Include remote" });
  const unknown = page.getByRole("checkbox", { name: "Include unknown" });
  assert.equal(await remote.isDisabled(), true, "the toggles wait for a limit");
  assert.equal(await unknown.isDisabled(), true);

  // 45 is the limit: Edge at 45 stays, Far at 46 goes; remote and unknown pass by default.
  await max.selectOption("45");
  await showsRows(["21", "22", "24", "25", "26", "27"]);
  assert.equal(param("commute"), "45");
  await page.getByRole("button", { name: /commute ≤ 45 min/ }).waitFor();

  // The boxes follow the URL, which updates in a navigation transition, so
  // click and wait for the URL rather than asserting the box flipped at once.
  await remote.click();
  await showsRows(["21", "22", "25", "26", "27"]);
  assert.equal(param("noremote"), "1");
  await unknown.click();
  await showsRows(["21", "22"]);
  assert.equal(param("nounknown"), "1");
  // Each toggle on its own: remote back in, unknown still out.
  await remote.click();
  await showsRows(["21", "22", "24"]);
  assert.equal(param("noremote"), null);
  assert.equal(param("nounknown"), "1");

  // A reload reads the same filter back from the URL.
  await page.reload();
  await showsRows(["21", "22", "24"]);
  assert.equal(await max.inputValue(), "45");
  assert.equal(await remote.isChecked(), true);
  assert.equal(await unknown.isChecked(), false);

  // The existing filters, sort and tabs still apply on top of it.
  await page.getByRole("combobox", { name: "Minimum score" }).selectOption("4");
  await showsRows(["21", "22"]);
  assert.equal(param("min"), "4");
  assert.equal(param("commute"), "45");
  // The default sort is Posted, so the first click lands on score descending.
  await page.getByRole("columnheader", { name: "score" }).getByRole("button").click();
  await until(async () => param("sort") === "score" && param("dir") === "-1", "descending score sort");
  await page.getByRole("columnheader", { name: "score" }).getByRole("button").click();
  await until(async () => param("sort") === "score" && param("dir") === "1", "ascending score sort");
  await until(async () => JSON.stringify(await shown()) === JSON.stringify(["22", "21"]), "rows sorted by score ascending");
  await page.getByPlaceholder("Search company or role…").fill("Edge");
  await showsRows(["22"]);
  await page.getByPlaceholder("Search company or role…").fill("");
  await showsRows(["21", "22"]);
  await page.getByRole("button", { name: /^APPLIED\b/ }).click();
  await until(async () => param("tab") === "APPLIED", "Applied tab");
  await showsRows(["22"]);
  assert.equal(param("commute"), "45");
  await page.getByRole("button", { name: /^ALL\b/ }).click();
  await until(async () => param("tab") === "ALL", "All tab");
  await showsRows(["21", "22"]);

  // A row link carries the filter to the report, and Back returns to it.
  const near = rows.filter({ has: page.getByRole("link", { name: "#21", exact: true }) });
  await near.getByRole("link", { name: "Engineer", exact: true }).click();
  await until(async () => new URL(page.url()).pathname === "/pipeline/21", "the report page");
  for (const [key, value] of [["commute", "45"], ["nounknown", "1"], ["min", "4"]]) assert.equal(param(key), value, key);
  await page.goBack();
  await until(async () => new URL(page.url()).pathname === "/pipeline", "the list again");
  await showsRows(["21", "22"]);
  assert.equal(await max.inputValue(), "45");
  assert.equal(await unknown.isChecked(), false);

  // A limit that drops every row says so and clears in one click.
  await page.goto(`${origin.origin}/pipeline?tab=ALL&commute=15&noremote=1&nounknown=1`);
  await page.getByRole("heading", { name: "No applications within a 15 min commute" }).waitFor();
  await page.getByRole("button", { name: "Clear commute filter" }).click();
  await showsRows(ALL_ROWS);
  assert.equal(param("commute"), null);
  assert.equal(param("noremote"), null);
  assert.equal(param("nounknown"), null);
  assert.deepEqual(errors, []);
});

test("without data/commute.tsv the Pipeline has no commute column and ignores a commute URL", { skip, timeout: 120_000 }, async (t) => {
  const { origin, page, errors, showsRows } = await openBrowser(t);
  const file = path.join(root, "data", "commute.tsv");
  const saved = fs.readFileSync(file, "utf8");
  fs.rmSync(file);
  t.after(() => fs.writeFileSync(file, saved));

  await page.goto(`${origin.origin}/pipeline?tab=ALL&commute=15&nounknown=1`);
  await showsRows(ALL_ROWS);
  assert.equal(await page.getByRole("columnheader", { name: "commute" }).count(), 0);
  assert.equal(await page.getByRole("combobox", { name: "Maximum commute" }).count(), 0);
  assert.equal(await page.locator("td[data-commute]").count(), 0);
  await page.getByRole("combobox", { name: "Minimum score" }).waitFor();

  // A file that is not the plugin's is named above the table; the rows stay.
  fs.writeFileSync(file, "company\tminutes\nFixture Near\t20\n");
  await page.reload();
  await showsRows(ALL_ROWS);
  await page.getByRole("alert").filter({ hasText: "data/commute.tsv" }).waitFor();
  assert.equal(await page.getByRole("columnheader", { name: "commute" }).count(), 0);
  assert.deepEqual(errors, []);
});
