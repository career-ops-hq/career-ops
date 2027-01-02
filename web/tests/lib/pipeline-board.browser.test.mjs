// Live-browser check for the Kanban view of the whole pipeline (disposable data
// only). Generate a root with node tests/fixtures/pipeline-board.mjs, start the
// web server with CAREER_OPS_ROOT set to it, then set PIPELINE_BOARD_TEST_URL
// and PIPELINE_BOARD_TEST_ROOT. tests/browser-suites.mjs does all of that.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PIPELINE_BOARD_TEST_URL;
const root = process.env.PIPELINE_BOARD_TEST_ROOT;

test("the Kanban view shows the whole pipeline and stays in the address", { skip: liveServerSkip("PIPELINE_BOARD_TEST_URL", "PIPELINE_BOARD_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const { origin, hostname } = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const tracker = path.join(root, "data/applications.md");
  const statusOf = (n) => fs.readFileSync(tracker, "utf8").split("\n").find((line) => line.startsWith(`| ${n} |`))?.split("|")[6]?.trim();

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const board = page.locator('[aria-label="Applications Kanban board"]');
  const column = (name) => board.getByRole("group", { name, exact: true });
  const mode = (name) => page.getByRole("group", { name: "Pipeline view mode" }).getByRole("button", { name });
  const stageTab = (name) => page.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`) });
  const closedToggle = column("Closed").getByRole("button", { name: "Closed", exact: true });
  async function until(check) {
    const start = Date.now();
    while (!await check()) {
      if (Date.now() - start > 15_000) assert.fail("UI did not reach expected state");
      await page.waitForTimeout(50);
    }
  }

  // Keeps list navigations waiting, so a click can land before one finishes.
  async function holdNavigation() {
    let open;
    let count = 0;
    const held = new Promise((resolve) => { open = resolve; });
    const list = (target) => target.pathname === "/pipeline";
    const hold = async (route) => {
      const headers = route.request().headers();
      if (!headers.rsc || headers["next-router-prefetch"]) return route.continue();
      count += 1;
      await held;
      await route.continue().catch(() => {});
    };
    await page.route(list, hold);
    return { started: () => count > 0, release: async () => { open(); await page.unroute(list, hold); } };
  }

  await t.test("every stage shows, whichever tab was open", async () => {
    await page.goto(`${origin}/pipeline?tab=APPLIED`);
    await mode("Kanban").click();
    await page.waitForURL(/view=kanban/);
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    await column("Applied").getByText("Fixture Beta").waitFor();
    assert.equal(await stageTab("APPLIED").count(), 0, "the board has no stage tabs");
    assert.equal(await board.getByText("Fixture Eta").count(), 0, "an archived role stays off the board");
  });

  await t.test("endings share one Closed column, folded until opened", async () => {
    assert.equal(await closedToggle.getAttribute("aria-expanded"), "false");
    assert.match(await column("Closed").innerText(), /\b3\b/);
    assert.equal(await board.getByText("Fixture Gamma").count(), 0);
    await closedToggle.click();
    for (const name of ["Fixture Gamma", "Fixture Delta", "Fixture Epsilon"]) await column("Closed").getByText(name).waitFor();
    for (const name of ["Rejected", "Discarded", "SKIP"]) assert.equal(await column(name).count(), 0);
  });

  await t.test("a stage with no roles is a narrow strip, and a search does not fold the others", async () => {
    const width = async (name) => (await column(name).boundingBox()).width;
    assert.ok(await width("Offer") < 60);
    assert.ok(await width("Applied") > 200);
    await page.getByLabel("Search applications").fill("Alpha");
    await until(async () => await board.getByText("Fixture Beta").count() === 0);
    assert.ok(await width("Applied") > 200);
    await page.getByLabel("Search applications").fill("");
    await column("Applied").getByText("Fixture Beta").waitFor();
  });

  await t.test("a closed posting is hidden until asked for", async () => {
    assert.equal(await board.getByText("Fixture Zeta").count(), 0);
    await page.getByRole("button", { name: "Show 1 closed posting", exact: true }).click();
    await column("Evaluated").getByText("Fixture Zeta").waitFor();
    await page.getByRole("button", { name: "Hide 1 closed posting", exact: true }).click();
    await until(async () => await board.getByText("Fixture Zeta").count() === 0);
  });

  await t.test("a reload, and the way back from a role, keep the board", async () => {
    await page.reload();
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    await column("Closed").getByText("Fixture Gamma").waitFor();
    await column("Evaluated").getByRole("link", { name: /Fixture Alpha/ }).click();
    await page.waitForURL(/\/pipeline\/1\?/);
    assert.match(page.url(), /view=kanban/);
    await page.goBack();
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
  });

  await t.test("a role moved to a folded column leaves the focus on that column", async () => {
    await closedToggle.click();
    assert.equal(await closedToggle.getAttribute("aria-expanded"), "false");
    await column("Applied").getByRole("button", { name: /^Edit status for Fixture Beta/ }).click();
    await column("Applied").getByRole("combobox").selectOption("Rejected");
    await until(() => statusOf(2) === "Rejected");
    await until(() => closedToggle.evaluate((element) => document.activeElement === element));
    assert.match(await column("Closed").innerText(), /\b4\b/);
  });

  await t.test("the Table comes back on the tab it was left on", async () => {
    await mode("Table").click();
    await until(() => !page.url().includes("view="));
    await until(async () => await stageTab("APPLIED").getAttribute("aria-pressed") === "true");
  });

  await t.test("?view=kanban opens the board with no tab in the address", async () => {
    await page.goto(`${origin}/pipeline?view=kanban`);
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    await mode("Table").click();
    await until(async () => await stageTab("INBOX").getAttribute("aria-pressed") === "true");
    // The board never loads the inbox, so leaving it has to.
    await until(async () => await page.getByText("Loading inbox…").count() === 0);
  });

  await t.test("Timeline chosen from the board shows roles, and its INBOX tab opens the inbox", async () => {
    await page.goto(`${origin}/pipeline?view=kanban`);
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    await mode("Timeline").click();
    await page.locator('[aria-label="Applications Timeline"]').getByText("Fixture Alpha").waitFor();
    // The view changes before the address does, so reload only once it has.
    await page.waitForURL(/view=timeline/);
    await page.reload();
    await page.locator('[aria-label="Applications Timeline"]').getByText("Fixture Alpha").waitFor();
    await stageTab("INBOX").click();
    await until(async () => await stageTab("INBOX").getAttribute("aria-pressed") === "true" && !page.url().includes("view="));
  });

  await t.test("a saved view of one stage opens that stage in the Table", async () => {
    await page.goto(`${origin}/pipeline?tab=EVALUATED`);
    await page.getByRole("button", { name: "Save view" }).click();
    await page.getByLabel("View name").fill("To decide");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.goto(`${origin}/pipeline?tab=APPLIED&view=kanban`);
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    await page.getByRole("button", { name: "To decide", exact: true }).click();
    await until(async () => await stageTab("EVALUATED").count() === 1 && await stageTab("EVALUATED").getAttribute("aria-pressed") === "true");
  });

  await t.test("a view saved on the board opens on the board, whichever tab is in the address", async () => {
    for (const [name, query] of [["Whole board", "view=kanban"], ["Board again", "tab=APPLIED&view=kanban"]]) {
      await page.goto(`${origin}/pipeline?${query}`);
      await column("Evaluated").getByText("Fixture Alpha").waitFor();
      await page.getByRole("button", { name: "Save view" }).click();
      await page.getByLabel("View name").fill(name);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByRole("button", { name, exact: true }).click();
      await page.waitForURL(/tab=ALL/);
      assert.match(page.url(), /view=kanban/);
      await column("Evaluated").getByText("Fixture Alpha").waitFor();
    }
  });

  await t.test("a quick change of mind about the view is kept", async () => {
    await page.goto(`${origin}/pipeline?tab=APPLIED`);
    await until(async () => await stageTab("APPLIED").count() === 1 && await stageTab("APPLIED").getAttribute("aria-pressed") === "true");
    const { release, started } = await holdNavigation();
    await mode("Kanban").click();
    await board.waitFor();
    await until(started);
    assert.doesNotMatch(page.url(), /view=kanban/, "the board shows before the address changes");
    await mode("Table").click();
    await board.waitFor({ state: "detached", timeout: 5_000 }).finally(release);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    assert.doesNotMatch(page.url(), /view=/);
    assert.match(page.url(), /tab=APPLIED/);
    assert.equal(await board.count(), 0, "the first click does not bring the board back");
  });

  await t.test("a role opened before the board has loaded leads back to the board", async () => {
    await page.goto(`${origin}/pipeline?tab=APPLIED`);
    await until(async () => await stageTab("APPLIED").count() === 1);
    const { release, started } = await holdNavigation();
    try {
      await mode("Kanban").click();
      const role = column("Evaluated").getByRole("link", { name: /Fixture Alpha/ });
      await role.waitFor();
      await until(started);
      assert.doesNotMatch(page.url(), /view=kanban/, "the board shows before the address changes");
      assert.match(await role.getAttribute("href"), /view=kanban/);
      await role.click();
      await page.waitForURL(/\/pipeline\/1\?/);
      assert.match(page.url(), /view=kanban/);
    } finally {
      await release();
    }
    await page.goBack();
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    assert.match(page.url(), /view=kanban/);
  });

  await t.test("a failed save stays visible when its column was folded meanwhile", async () => {
    await page.goto(`${origin}/pipeline?view=kanban`);
    await column("Evaluated").getByText("Fixture Alpha").waitFor();
    if (await closedToggle.getAttribute("aria-expanded") === "false") await closedToggle.click();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/status", async (route) => {
      await gate;
      await route.fulfill({ status: 503, json: { error: "Fixture tracker busy" } });
    });
    await column("Closed").getByRole("button", { name: /^Edit status for Fixture Gamma/ }).click();
    await column("Closed").getByRole("combobox").selectOption("Discarded");
    await closedToggle.click();
    release();
    await page.getByRole("alert").filter({ hasText: "Application #3 was not saved. Fixture tracker busy" }).waitFor();
    await closedToggle.click();
    await column("Closed").getByRole("alert").waitFor();
    assert.equal(await page.getByRole("alert").filter({ hasText: "Fixture tracker busy" }).count(), 1, "the open column shows it once");
    assert.equal(statusOf(3), "Rejected");
    await page.unroute("**/api/status");
  });

  assert.deepEqual(errors, []);
});
