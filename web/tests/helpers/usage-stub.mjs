// tests/helpers/usage-stub.mjs — answers /api/usage inside the web servers
// tests/browser-suites.mjs starts.
//
// The usage meter is on every page, and its route runs the `claude` of whoever
// runs the tests and reads all of their Claude Code logs. On a machine with many
// logs that can outlast a suite's wait for a quiet network. Preloaded with
// --import, this gives the answer a machine without Claude gives, as in CI, so
// the meter stays hidden. Any other request goes through untouched, except
// /__usage-stub, which the runner asks to know that the stub was loaded.

import http from "node:http";

const ANSWERED = ["/api/usage", "/__usage-stub"];
const realEmit = http.Server.prototype.emit;

http.Server.prototype.emit = function emit(event, ...args) {
  const [req, res] = args;
  if (event !== "request" || !ANSWERED.includes(req.url.split("?")[0])) return realEmit.call(this, event, ...args);
  const none = { tokens: 0, messages: 0 };
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ window5h: none, window7d: none, computedAt: Date.now(), plan: null }));
  return true;
};
