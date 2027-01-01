// tests/helpers/page-swap.mjs — a page load in a browser suite ends when React
// has removed the server's hidden copy of the page.
//
// A route with a loading.tsx is streamed: the server sends the skeleton, then
// the page itself inside <div hidden id="S:0"> at the end of <body>, and React
// swaps it in on a later frame. When an update reaches that part of the tree
// before the swap, React renders the page in the browser instead, and the hidden
// copy stays in the document until the swap step deletes it. Nobody sees it, but
// a locator does: six rows where there are three, or a strict mode error.
//
// All of these boxes are in the document once it has been parsed, and none comes
// back, so waiting for them after a navigation is enough. This only waits. It
// hides nothing from a suite, and a copy React never removes fails the navigation.

import { createRequire } from "node:module";

const HIDDEN_COPY = 'div[hidden][id^="S:"]';
const wrapped = new WeakSet();

function waitForSwap(page) {
  for (const name of ["goto", "reload", "goBack", "goForward"]) {
    const navigate = page[name];
    page[name] = async (...args) => {
      const response = await navigate.apply(page, args);
      try {
        await page.waitForFunction((selector) => !document.querySelector(selector), HIDDEN_COPY);
      } catch (error) {
        if (error.name !== "TimeoutError") throw error; // the page or browser went away
        throw new Error(`page.${name}: the server's hidden copy of the page (${HIDDEN_COPY}) was not removed after loading`, { cause: error });
      }
      return response;
    };
  }
}

/** Make every page this process opens through Playwright wait for the swap. */
export function waitForPageSwaps() {
  const { chromium } = createRequire(import.meta.url)("playwright-core");
  if (wrapped.has(chromium)) return;
  wrapped.add(chromium);
  const launch = chromium.launch;
  chromium.launch = async (...args) => {
    const browser = await launch.apply(chromium, args);
    // browser.newPage() opens its context through newContext() too.
    const newContext = browser.newContext;
    browser.newContext = async (...options) => {
      const context = await newContext.apply(browser, options);
      context.on("page", waitForSwap);
      return context;
    };
    return browser;
  };
}
