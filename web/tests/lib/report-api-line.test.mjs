// Tests for the bug reporter's `[api]` ring entry (src/lib/report/api-line.mjs).
//
// The entry used to be `[api] <pathname> → <status>`, so a report could not
// tell a GET /api/cv-studio/N → 422 (unsupported CV layout) from a POST
// (the PDF render behind Save for apply failed): #7409. It now carries the
// method, and still never a query string or a body.
//
// Run:  node --test tests/lib/report-api-line.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { apiFailureLine, MAX_METHOD, requestMethod } from "../../src/lib/report/api-line.mjs";

const ORIGIN = "http://localhost:3000";
const fail = (status) => ({ ok: false, status });

test("api line: a string URL with no init is a GET", () => {
  assert.equal(apiFailureLine("/api/cv-studio/593", undefined, fail(422), ORIGIN), "[api] GET /api/cv-studio/593 → 422");
});

test("api line: init.method names the method, upper-cased", () => {
  assert.equal(
    apiFailureLine("/api/cv-studio/593", { method: "post", body: "{}" }, fail(422), ORIGIN),
    "[api] POST /api/cv-studio/593 → 422",
  );
  assert.equal(
    apiFailureLine("/api/cv-studio/593", { method: "PUT" }, fail(422), ORIGIN),
    "[api] PUT /api/cv-studio/593 → 422",
  );
});

test("api line: a Request's own method is used, and init.method overrides it", () => {
  const req = new Request(`${ORIGIN}/api/tracker`, { method: "DELETE" });
  assert.equal(apiFailureLine(req, undefined, fail(500), ORIGIN), "[api] DELETE /api/tracker → 500");
  assert.equal(apiFailureLine(req, { method: "PATCH" }, fail(500), ORIGIN), "[api] PATCH /api/tracker → 500");
  assert.equal(apiFailureLine(new Request(`${ORIGIN}/api/x`), undefined, fail(404), ORIGIN), "[api] GET /api/x → 404");
});

test("api line: a URL object is read like a string", () => {
  assert.equal(apiFailureLine(new URL(`${ORIGIN}/api/scan`), { method: "POST" }, fail(502), ORIGIN), "[api] POST /api/scan → 502");
});

test("api line: pathname only, never the query string or the body", () => {
  const line = apiFailureLine(
    "/api/search?company=Acme%20Corp&q=secret",
    { method: "POST", body: JSON.stringify({ answer: "private" }) },
    fail(500),
    ORIGIN,
  );
  assert.equal(line, "[api] POST /api/search → 500");
  assert.ok(!line.includes("Acme"));
  assert.ok(!line.includes("private"));
  const req = new Request(`${ORIGIN}/api/search?company=Acme#frag`, { method: "POST", body: "private" });
  assert.equal(apiFailureLine(req, undefined, fail(500), ORIGIN), "[api] POST /api/search → 500");
});

test("api line: nothing for a successful call or a non-API path", () => {
  assert.equal(apiFailureLine("/api/cv-studio/593", { method: "POST" }, { ok: true, status: 200 }, ORIGIN), null);
  assert.equal(apiFailureLine("/_next/static/chunk.js", undefined, fail(404), ORIGIN), null);
  assert.equal(apiFailureLine("https://example.com/api/x", undefined, fail(500), ORIGIN), "[api] GET /api/x → 500");
});

test("api line: an unparseable URL records nothing instead of throwing", () => {
  assert.equal(apiFailureLine("http://[bad", undefined, fail(500), ORIGIN), null);
});

test("requestMethod: falls back to GET, and refuses a value that is not an HTTP token", () => {
  assert.equal(requestMethod("/api/x", undefined), "GET");
  assert.equal(requestMethod("/api/x", {}), "GET");
  assert.equal(requestMethod("/api/x", { method: "" }), "GET");
  assert.equal(requestMethod("/api/x", { method: "GET /api/other → 200" }), "?");
});

test("requestMethod: any HTTP token is kept, whatever its punctuation, digits or length", () => {
  assert.equal(requestMethod("/api/x", { method: "x_report2" }), "X_REPORT2");
  assert.equal(requestMethod("/api/x", { method: "M-SEARCH" }), "M-SEARCH");
  assert.equal(requestMethod("/api/x", { method: "A!#$%&'*+-.^_`|~9" }), "A!#$%&'*+-.^_`|~9");
  assert.equal(requestMethod("/api/x", { method: "UPDATEREDIRECTREF" }), "UPDATEREDIRECTREF");
  assert.equal(requestMethod("/api/x", { method: "BASELINE-CONTROL-EXTENDED" }), "BASELINE-CONTROL-EXTENDED");
  const req = new Request(`${ORIGIN}/api/x`, { method: "X_REPORT2" });
  assert.equal(apiFailureLine(req, undefined, fail(500), ORIGIN), "[api] X_REPORT2 /api/x → 500");
});

test("api line: a long method is cut with a marker, so the pathname and status survive the line cap", () => {
  const method = "X".repeat(300);
  const line = apiFailureLine("/api/cv-studio/593", { method }, fail(422), ORIGIN);
  assert.equal(line, `[api] ${"X".repeat(MAX_METHOD)}… /api/cv-studio/593 → 422`);
  // logbuf's push() keeps the first 300 characters of a line.
  assert.ok(line.slice(0, 300).endsWith("/api/cv-studio/593 → 422"));
  assert.equal(requestMethod("/api/x", { method: "Y".repeat(MAX_METHOD) }), "Y".repeat(MAX_METHOD));
  assert.equal(requestMethod("/api/x", { method: "Y".repeat(MAX_METHOD + 1) }), `${"Y".repeat(MAX_METHOD)}…`);
});

test("requestMethod: separators and non-ASCII are not token characters", () => {
  for (const method of ["GET POST", "GET/1", "GET:", "(GET)", "GÉT", "GET\t", '"GET"']) {
    assert.equal(requestMethod("/api/x", { method }), "?", method);
  }
});

test("requestMethod: a non-ASCII letter that upper-cases to ASCII is still refused", () => {
  // "geß".toUpperCase() is "GESS" and "ſet".toUpperCase() is "SET": valid
  // tokens, so the check must run on the method as given.
  for (const method of ["geß", "ſet", "ﬀ"]) {
    assert.equal(requestMethod("/api/x", { method }), "?", method);
  }
  assert.equal(apiFailureLine("/api/x", { method: "ſet" }, fail(500), ORIGIN), "[api] ? /api/x → 500");
});
