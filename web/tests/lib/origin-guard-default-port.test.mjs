// The no-Sec-Fetch-Site fallback compares the browser-normalized Origin host
// (new URL(origin).host drops the scheme's default port) with the raw Host
// header, so a same-origin request on the default port — Host: localhost:80 +
// Origin: http://localhost — is refused 403. Compare both normalized.
//
// Run:  node --test tests/lib/origin-guard-default-port.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRequest } from "../../src/lib/origin-guard.mjs";

test("a same-origin request on the scheme's default port is allowed", () => {
  const https = checkRequest({ secFetchSite: null, origin: "https://localhost", host: "localhost:443", allowedHosts: new Set() });
  assert.equal(https.ok, true, JSON.stringify(https));
  const http = checkRequest({ secFetchSite: null, origin: "http://localhost", host: "localhost:80", allowedHosts: new Set() });
  assert.equal(http.ok, true, JSON.stringify(http));
});

test("a mismatched Origin is still refused", () => {
  const bad = checkRequest({ secFetchSite: null, origin: "https://evil.example", host: "localhost:80", allowedHosts: new Set() });
  assert.equal(bad.ok, false);
});

test("a malformed Host is still refused, not canonicalized into a match", () => {
  for (const host of ["localhost:80/x", "localhost:80?x", "localhost:80#x", "user@localhost:80", "localhost:"]) {
    const r = checkRequest({ secFetchSite: null, origin: "http://localhost", host, allowedHosts: new Set() });
    assert.equal(r.ok, false, `Host ${JSON.stringify(host)} should be refused: ${JSON.stringify(r)}`);
  }
});
