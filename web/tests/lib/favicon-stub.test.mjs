// The browser suites' servers preload tests/helpers/favicon-stub.mjs, so no
// suite depends on what Google answers about a logo, or how fast.
//
// Run:  node --test tests/lib/favicon-stub.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const seen = [];
const realFetch = globalThis.fetch;
let lastInit;
globalThis.fetch = async (input, init) => {
  seen.push(input instanceof Request ? input.url : String(input));
  lastInit = init;
  return new Response("passed through", { status: 418 });
};
await import("../helpers/favicon-stub.mjs");
const { resolveLogo } = await import("../../src/lib/core/logo-fetch.mjs");
test.after(() => { globalThis.fetch = realFetch; });

test("the logo lookup finds an icon without a request leaving the server", async () => {
  // The stub has to know the address logo-fetch.mjs really asks, and its icon
  // has to be big enough not to count as Google's placeholder.
  const logo = await resolveLogo(["fixture-alpha.example"], globalThis.fetch);
  assert.equal(logo.kind, "hit");
  assert.deepEqual([...new Uint8Array(logo.bytes).slice(1, 4)], [...Buffer.from("PNG")]);
  assert.deepEqual(seen, []);
});

test("every other request goes through untouched", async () => {
  const urls = [
    "http://127.0.0.1:9/api/pipeline",
    "https://www.google.com/search?q=https://www.google.com/s2/favicons?domain=a.example",
  ];
  for (const input of [urls[0], new URL(urls[1]), new Request(urls[0])]) {
    assert.equal((await fetch(input)).status, 418);
  }
  assert.deepEqual(seen, [urls[0], new URL(urls[1]).href, urls[0]]);
  // The method, headers and time limit travel in the second argument.
  const init = { method: "POST" };
  await fetch(urls[0], init);
  assert.equal(lastInit, init);
});
