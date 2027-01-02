// Run with EXPLORE_AI_FAILED_TEST_URL=http://127.0.0.1:35423 against disposable data.
//
// What Explore shows after an AI search whose CLI failed. /api/explore/ai is
// answered by the test with the event stream the route sends, so no CLI runs.
// The route's side is in explore-ai-failed-tool.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const base = process.env.EXPLORE_AI_FAILED_TEST_URL;
const skip = liveServerSkip("EXPLORE_AI_FAILED_TEST_URL");

const OFFER = { url: "https://jobs.example.test/platform-1", title: "Platform Engineer", company: "Acme", location: "Remote", source: "ai-search", why: "fits" };
const ENVELOPE = `<<offer:${JSON.stringify(OFFER)}>>\n`;
const REASON = "[Claude Code: search incomplete — API Error: 529 Overloaded]";
const lines = (...events) => events.map((event) => JSON.stringify(event) + "\n").join("");
const text = (value) => ({ type: "text", text: value, failed: false });
const DONE = { type: "complete", text: " ", failed: false };
const FAILED = { type: "complete", text: REASON, failed: true };
const INCOMPLETE = "the search stopped early, so this list may be incomplete";
const NOTHING = "No public matches — yet.";
const LOCKED = "Fixture: the pipeline file is locked.";

/** Open Explore's AI search with a CLI chosen, answer the search with `stream`, and run it. */
async function runSearch(t, stream) {
  const origin = new URL(base);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "claude" })));
  await page.route("**/api/explore/ai", (route) => route.fulfill({ contentType: "application/x-ndjson", body: stream }));
  await page.route("**/api/explore/add", (route) => route.fulfill({ json: { added: 0, error: LOCKED } }));
  await page.route("**/api/logo?**", (route) => route.abort());
  await page.goto(`${origin.origin}/explore?mode=ai&intent=platform+roles`);
  await page.getByRole("button", { name: "Search the open web" }).click();
  return page;
}

test("a CLI that failed before any offer shows the failure and its reason, not an empty result", { skip, timeout: 90_000 }, async (t) => {
  const page = await runSearch(t, lines(FAILED));
  await page.getByText("Couldn’t finish the search.").waitFor();
  assert.equal(await page.getByText(REASON, { exact: true }).count(), 1);
  assert.equal(await page.getByText(NOTHING).count(), 0);
});

test("a CLI that failed after an offer shows the offer, marks the list incomplete and gives the reason", { skip, timeout: 90_000 }, async (t) => {
  const page = await runSearch(t, lines(text(`Searching.\n${ENVELOPE}`), FAILED));
  await page.getByText(INCOMPLETE).waitFor();
  assert.equal(await page.getByText("Platform Engineer").count(), 1);
  assert.equal(await page.getByText(REASON, { exact: true }).count(), 1);
  // The roles stay when the mode is switched, and so does their note. The
  // scan's note about boards it could not reach is not theirs.
  await page.locator("button[aria-pressed]", { hasText: "Scan" }).first().click();
  await page.getByText("0 tokens spent").waitFor();
  assert.equal(await page.getByText("Platform Engineer").count(), 1);
  assert.equal(await page.getByText(INCOMPLETE).count(), 1);
  assert.equal(await page.getByText("some boards were unreachable").count(), 0);
  assert.equal(await page.getByText(REASON, { exact: true }).count(), 1);
});

test("a search that finished shows no notice, and a failed Add says why", { skip, timeout: 90_000 }, async (t) => {
  const page = await runSearch(t, lines(text(`Searching.\n${ENVELOPE}`), DONE));
  const add = page.getByRole("button", { name: "Add to pipeline" });
  await add.waitFor();
  assert.equal(await page.getByText(INCOMPLETE).count(), 0);
  assert.equal(await page.getByText("search incomplete").count(), 0);
  // The results list hid its message line after an AI search, so a role that
  // could not be added said nothing.
  await add.click();
  await page.getByText(LOCKED, { exact: true }).waitFor();
  assert.equal(await add.isEnabled(), true, "the role is not marked as added");
});

test("a search that finished with nothing still says that nothing matched", { skip, timeout: 90_000 }, async (t) => {
  const page = await runSearch(t, lines(text("Nothing public matched.\n"), DONE));
  await page.getByText(NOTHING).waitFor();
  assert.equal(await page.getByText("Couldn’t finish the search.").count(), 0);
});
