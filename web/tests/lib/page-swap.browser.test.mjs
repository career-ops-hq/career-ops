// A page load in the browser suites ends with one copy of the page
// (tests/helpers/page-swap.mjs). Disposable data only: generate a root with
// node tests/fixtures/pipeline-status.mjs, start the web server with
// CAREER_OPS_ROOT set to it, then set PAGE_SWAP_TEST_URL.
// tests/browser-suites.mjs does all of that.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PAGE_SWAP_TEST_URL;
const skip = liveServerSkip("PAGE_SWAP_TEST_URL");

// $RV is the function React's inline script calls to swap the streamed page in
// and delete the hidden copy. This holds it back until the rows are in the
// document twice, so that short moment happens on every load, then lets it run
// (release) or never does.
function holdSwap(release) {
  let swap;
  let run;
  window.__sawTwice = false;
  // React can render the page before or after it calls the swap, so check on both.
  const check = () => {
    if (window.__sawTwice || !run || document.querySelectorAll("tbody tr").length !== 6) return;
    window.__sawTwice = true;
    if (release) setTimeout(run, 300);
  };
  Object.defineProperty(window, "$RV", {
    configurable: true,
    get: () => swap && ((boundaries) => { run = () => swap(boundaries); check(); }),
    set: (value) => { swap = value; },
  });
  new MutationObserver(check).observe(document, { childList: true, subtree: true });
}

async function openBrowser(t) {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  return browser;
}

test("a page load ends after React removed the server's hidden copy", { skip, timeout: 60_000 }, async (t) => {
  const browser = await openBrowser(t);
  const context = await browser.newContext();
  // One page from the browser and one from a context: suites open both ways.
  for (const page of [await browser.newPage(), await context.newPage()]) {
    await page.addInitScript(holdSwap, true);
    for (const load of [() => page.goto(`${url}/pipeline?tab=ALL`), () => page.reload()]) {
      await load();
      assert.ok(await page.evaluate(() => window.__sawTwice), "the page was in the document twice while it loaded");
      assert.equal(await page.locator("tbody tr").count(), 3);
    }
  }
});

test("a hidden copy that is never removed fails the page load", { skip, timeout: 60_000 }, async (t) => {
  const browser = await openBrowser(t);
  const page = await browser.newPage();
  await page.addInitScript(holdSwap, false);
  page.setDefaultTimeout(2_000);
  page.setDefaultNavigationTimeout(30_000);
  await assert.rejects(page.goto(`${url}/pipeline?tab=ALL`), /hidden copy of the page .* was not removed/);
});
