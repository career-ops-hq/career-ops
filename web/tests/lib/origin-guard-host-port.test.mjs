// normalizeHost() strips a port from an unbracketed host:port without checking
// the port is numeric (the bracketed IPv6 branch already requires /^:\d*$/), so
// Host: localhost:abc normalized to "localhost" and passed the loopback Host
// filter. A malformed Host should be refused, not silently normalized.
//
// Run:  node --test tests/lib/origin-guard-host-port.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeHost, checkRequest } from "../../src/lib/origin-guard.mjs";

test("a non-numeric port is not stripped from an unbracketed Host", () => {
  assert.equal(normalizeHost("localhost:abc"), "localhost:abc");
  assert.equal(normalizeHost("localhost:80x"), "localhost:80x");
});

test("a malformed Host does not pass the request guard as loopback", () => {
  const decision = checkRequest({
    secFetchSite: "same-origin",
    origin: null,
    host: "localhost:abc",
    allowedHosts: new Set(),
  });
  assert.equal(decision.ok, false);
});

test("a numeric port is still stripped", () => {
  assert.equal(normalizeHost("localhost:3000"), "localhost");
  assert.equal(normalizeHost("localhost:"), "localhost");
});
