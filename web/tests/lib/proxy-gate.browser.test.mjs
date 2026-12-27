// Live-server regression for src/proxy.ts, the Host/Origin gate in front of
// every route. origin-guard.test.mjs covers checkRequest() and reads the
// matcher out of proxy.ts as text; neither shows that the built app runs the
// gate. A matcher that stops covering /api, or a proxy Next.js no longer picks
// up, passes both and leaves every route open. This sends raw HTTP to the
// built app, so it runs no browser; it lives with the browser suites because
// tests/browser-suites.mjs is what boots the built app.
//
// Run it with `npm run build`, then `npm run test:browser proxy-gate`; or start
// the built server against disposable data (node tests/fixtures/blank.mjs) and
// PROXY_GATE_TEST_URL=http://127.0.0.1:3000 node --test this-file.mjs.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PROXY_GATE_TEST_URL;

// GET and POST, API and page. /api/run and /api/status spawn or write when
// the gate lets a request through; the empty body makes them answer 400
// instead, so a regression fails this test without doing either.
const ROUTES = [
  { method: "GET", path: "/api/pipeline" },
  { method: "GET", path: "/api/version" },
  { method: "POST", path: "/api/run" },
  { method: "POST", path: "/api/status" },
  { method: "GET", path: "/pipeline" },
];

// Raw node:http, not fetch(): fetch picks its own Host and Sec-Fetch-Site, and
// these requests have to spell both.
function send(base, { method, path }, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: base.hostname, port: base.port, method, path, headers: { ...headers, "Content-Length": "0" }, timeout: 30_000 },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("timeout", () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.on("error", reject);
    req.end();
  });
}

// The refusal is the proxy's own JSON, so a route that answers 403 for some
// other reason cannot stand in for the gate.
function assertRefused(res, reason, where) {
  assert.equal(res.status, 403, `${where}: status`);
  assert.match(JSON.parse(res.body).error, reason, `${where}: refusal reason`);
}

test("the built app's proxy refuses cross-site and foreign-Host requests and lets its own through", { skip: liveServerSkip("PROXY_GATE_TEST_URL"), timeout: 180_000 }, async () => {
  const base = new URL(url);
  assert.ok(["localhost", "127.0.0.1"].includes(base.hostname), `loopback server, got ${base.hostname}`);
  const self = `http://${base.host}`;
  const evil = "https://evil.example";

  for (const route of ROUTES) {
    const where = `${route.method} ${route.path}`;

    // A drive-by page's fetch: the browser marks it cross-site.
    assertRefused(
      await send(base, route, { Host: base.host, "Sec-Fetch-Site": "cross-site", Origin: evil }),
      /Sec-Fetch-Site: cross-site/,
      `${where} cross-site`,
    );

    // An older browser with no Fetch Metadata: the foreign Origin alone.
    assertRefused(
      await send(base, route, { Host: base.host, Origin: evil }),
      /Origin does not match Host/,
      `${where} foreign Origin`,
    );

    // DNS rebinding: the attacker's name resolves to loopback, so the request
    // is same-origin to the browser and only the Host header gives it away.
    const rebound = `evil.example:${base.port}`;
    assertRefused(
      await send(base, route, { Host: rebound, "Sec-Fetch-Site": "same-origin", Origin: `http://${rebound}` }),
      /host is not allowed/,
      `${where} foreign Host`,
    );
  }

  // The app's own traffic still gets through, so the refusals above are the
  // gate deciding, not a server that refuses everything.
  for (const route of ROUTES.filter((r) => r.method === "GET")) {
    const res = await send(base, route, { Host: base.host, "Sec-Fetch-Site": "same-origin", Origin: self });
    assert.notEqual(res.status, 403, `${route.method} ${route.path} same-origin: ${res.body.slice(0, 200)}`);
    assert.ok(res.status < 500, `${route.method} ${route.path} same-origin answered ${res.status}`);
  }
});
