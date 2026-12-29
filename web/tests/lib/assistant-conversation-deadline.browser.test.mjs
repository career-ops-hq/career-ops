// Synthetic browser regression: no real conversation storage or model provider.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.ASSISTANT_DEADLINE_TEST_URL;
test("conversation deadlines release the composer without dispatching an unsaved turn", { skip: liveServerSkip("ASSISTANT_DEADLINE_TEST_URL"), timeout: 60_000 }, async t => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const fixture = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", new URL(url).origin);
    res.setHeader("Access-Control-Allow-Methods", "PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.end();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write('{"revision":');
  });
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  for (const mode of ["put", "get", "body", "success"]) {
    const page = await browser.newPage();
    let modeActive = true, saved, revision = 0, posts = 0, writes = 0;
    await page.addInitScript(() => {
      localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
      const original = window.setTimeout;
      window.setTimeout = (fn, delay, ...args) => original(fn, window.__shortenConversationDeadline && delay === 10000 ? 1000 : delay, ...args);
    });
    await page.route("**/api/**", route => route.request().method() === "GET" ? route.continue() : route.abort());
    await page.route("**/api/clis", route => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
    await page.route("**/api/usage", route => route.fulfill({ json: {} }));
    await page.route("**/api/assistant", route => { posts++; return route.fulfill({ contentType: "text/plain", body: "Synthetic reply" }); });
    await page.route("**/api/assistant/chats**", async route => {
      const req = route.request();
      if (req.method() === "PUT") {
        writes++;
        if (modeActive && mode === "put") return new Promise(resolve => { page.once("close", resolve); });
        if (modeActive && mode === "body") return route.continue({ url: `http://127.0.0.1:${fixture.address().port}/stall` });
        saved = { ...req.postDataJSON(), revision: ++revision, title: "Fixture" };
        return route.fulfill({ json: saved });
      }
      if (modeActive && mode === "get" && saved) return new Promise(resolve => { page.once("close", resolve); });
      return route.fulfill({ json: { chats: saved ? [{ id: saved.id, title: saved.title, revision }] : [], errors: [] } });
    });
    await page.goto(`${url}/pipeline?tab=ALL`);
    await page.getByRole("button", { name: "Ask the assistant", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Message to assistant", exact: true });
    await input.fill(`fictional ${mode}`);
    const send = page.getByRole("button", { name: "Send", exact: true });
    await send.waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector('button[aria-label="Send"]').disabled, null, { timeout: 15000 });
    await page.evaluate(() => { window.__shortenConversationDeadline = true; });
    await send.click();
    if (mode !== "success") {
      await page.getByRole("region", { name: "Assistant", exact: true }).getByText("Saving conversation and refreshing history before sending.", { exact: true }).waitFor();
      const alert = page.getByRole("alert").filter({ hasText: /conversation/i }).first();
      await alert.waitFor({ timeout: 5000 });
      assert.match(await alert.innerText(), mode === "get" ? /history refresh/i : /save failed or timed out/i);
      assert.equal(posts, 0, `${mode}: assistant must not start`);
      assert.equal(await page.getByRole("button", { name: "Discard unsaved changes and start new chat" }).count(), 0);
      assert.ok(await page.getByText(`fictional ${mode}`, { exact: true }).count());
      const priorWrites = writes;
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.equal(writes, priorWrites, "uncertain writes must not be retried automatically");
      modeActive = false;
      await page.getByRole("button", { name: "Retry save", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('[role="alert"]'));
      assert.equal(posts, 0, "retrying a save must not send to the assistant");
      await input.fill(`fictional ${mode}`);
      await send.click();
    }
    await page.getByText("Synthetic reply", { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(posts, 1, `${mode}: exactly one explicit assistant dispatch`);
    await page.close();
  }
});
