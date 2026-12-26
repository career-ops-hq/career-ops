// tests/helpers/favicon-stub.mjs — answers the logo proxy's favicon lookup
// inside the web servers tests/browser-suites.mjs starts.
//
// /api/logo asks Google's favicon service about every company on a page, the
// fixtures' made-up ones included. "No icon" becomes a 404, which Chrome logs as
// a console error, and slow answers can keep a page from finishing its load. So
// a suite's outcome depended on the internet. Preloaded with --import, this
// gives the server one fixed answer, an icon at once. Any other request goes
// through untouched.

// A 1×1 PNG, padded: logo-fetch.mjs takes a very small answer for Google's
// placeholder. Image decoders ignore bytes after the PNG's end.
const ICON = Buffer.concat([
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  Buffer.alloc(512),
]);

const realFetch = globalThis.fetch;

globalThis.fetch = function fetch(input, init) {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith("https://www.google.com/s2/favicons?")) return realFetch(input, init);
  return Promise.resolve(new Response(ICON, { headers: { "Content-Type": "image/png" } }));
};
