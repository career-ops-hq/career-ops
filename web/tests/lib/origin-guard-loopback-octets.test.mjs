import test from "node:test";
import assert from "node:assert/strict";
import { isLoopbackHost, checkRequest } from "../../src/lib/origin-guard.mjs";

test("isLoopbackHost rejects out-of-range octets in 127.x addresses", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("127.255.255.254"), true);
  assert.equal(isLoopbackHost("127.256.0.1"), false);
  assert.equal(isLoopbackHost("127.0.0.999"), false);
});

test("checkRequest refuses a Host header with an out-of-range 127 octet", () => {
  const res = checkRequest({
    secFetchSite: null,
    origin: null,
    host: "127.256.0.1:3000",
    allowedHosts: new Set(),
    allowedOrigins: new Set(),
  });
  assert.equal(res.ok, false);
});
