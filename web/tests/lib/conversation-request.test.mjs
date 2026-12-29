import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { conversationRequest } from "../../src/lib/conversation-request.mjs";

test("conversation requests bound headers and body, honor cancellation, and return successful JSON", async t => {
  const server = http.createServer((req, res) => {
    if (req.url === "/headers") return;
    if (req.url === "/body") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"value":');
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"value":42}');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of ["/headers", "/body"]) {
    await assert.rejects(conversationRequest(base + path, {}, 100), { name: "TimeoutError" });
  }
  const controller = new AbortController();
  const pending = conversationRequest(base + "/body", { signal: controller.signal }, 5000);
  setTimeout(() => controller.abort(new DOMException("Cancelled", "AbortError")), 100);
  await assert.rejects(pending, { name: "AbortError" });
  const cancelled = new AbortController();
  cancelled.abort(new DOMException("Cancelled", "AbortError"));
  await assert.rejects(conversationRequest(base, { signal: cancelled.signal }, 100), { name: "AbortError" });
  assert.deepEqual(await conversationRequest(base, {}, 1000), { value: 42 });
});
