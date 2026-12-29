// The browser suites' servers preload tests/helpers/usage-stub.mjs, so no suite
// runs the developer's own `claude` or reads their Claude Code logs.
//
// Run:  node --test tests/lib/usage-stub.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { test } from "node:test";
import "../helpers/usage-stub.mjs";

const seen = [];
const server = http.createServer((req, res) => {
  seen.push(`${req.method} ${req.url}`);
  res.writeHead(418).end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

test("/api/usage is answered as on a machine without Claude, and never reaches the app", async () => {
  for (const url of ["/api/usage", "/api/usage?refresh=1"]) {
    const response = await fetch(base + url);
    assert.equal(response.status, 200);
    const { computedAt, ...usage } = await response.json();
    assert.equal(typeof computedAt, "number");
    assert.deepEqual(usage, { window5h: { tokens: 0, messages: 0 }, window7d: { tokens: 0, messages: 0 }, plan: null });
  }
  assert.deepEqual(seen, []);
  // The stub has to know the address the meter really asks.
  const meter = fs.readFileSync(new URL("../../src/components/usage-meter.tsx", import.meta.url), "utf8");
  assert.match(meter, /fetch\("\/api\/usage"\)/);
});

test("the runner can ask whether the stub was loaded", async () => {
  assert.equal((await fetch(`${base}/__usage-stub`)).status, 200);
  assert.deepEqual(seen, []);
});

test("every other request goes through untouched", async () => {
  for (const [method, url] of [["GET", "/"], ["POST", "/api/run"], ["GET", "/api/usage-log"]]) {
    assert.equal((await fetch(base + url, { method })).status, 418);
  }
  assert.deepEqual(seen, ["GET /", "POST /api/run", "GET /api/usage-log"]);
});
