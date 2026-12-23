import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dataRootGate, refusalPage } from "../../src/lib/data-root-gate.mjs";
import { UnsafeDataRootError } from "../../src/lib/core/data-root.mjs";

const WEB = path.resolve(import.meta.dirname, "../..");
const HOST = { homedir: () => "/home/u" };
const refused = new UnsafeDataRootError("/home/u/.claude/plugins/cache/career-ops", "CAREER_OPS_ROOT", HOST);
const refuse = () => {
  throw refused;
};
const usable = () => "/home/u/career-ops-data";

test("a usable data root lets every request through", () => {
  for (const p of ["/api/documents", "/api/doctor", "/pipeline", "/"]) {
    assert.equal(dataRootGate(p, usable), null, p);
  }
});

test("a refused data root answers an API call with the refusal message (#7952)", () => {
  for (const p of ["/api/documents", "/api/followups", "/api/run", "/api"]) {
    assert.deepEqual(dataRootGate(p, refuse), { api: true, message: refused.message }, p);
  }
  assert.match(refused.message, /^CAREER_OPS_ROOT points inside a Claude Code plugin install/);
});

test("a refused data root sends a page request to the refusal page", () => {
  for (const p of ["/", "/pipeline", "/pipeline/12", "/apiary"]) {
    assert.deepEqual(dataRootGate(p, refuse), { api: false, message: refused.message }, p);
  }
});

test("doctor still runs with a refused root, so it can report the refusal itself", () => {
  assert.equal(dataRootGate("/api/doctor", refuse), null);
  assert.deepEqual(dataRootGate("/api/doctor/x", refuse), { api: true, message: refused.message });
});

test("any other resolver error reaches the route as before", () => {
  const broken = () => {
    throw new Error("EACCES: permission denied");
  };
  assert.equal(dataRootGate("/api/documents", broken), null);
  assert.equal(dataRootGate("/pipeline", broken), null);
});

test("the proxy runs the data-root check after the origin guard, and answers API calls with 400", () => {
  const proxy = readFileSync(path.join(WEB, "src/proxy.ts"), "utf8");
  const guard = proxy.indexOf("if (!decision.ok)");
  const gate = proxy.indexOf("dataRootGate(req.nextUrl.pathname, careerOpsRoot)");
  assert.ok(guard > 0 && gate > guard, "the refusal names a folder on disk, so the origin guard must run first");
  assert.match(proxy, /if \(refused\?\.api\) \{[\s\S]*?status: 400 \}/);
  // The page is served, not rewritten to: under the launcher's 127.0.0.1 bind
  // Next proxies a rewrite to localhost (vercel/next.js#94745) and every page
  // answered 500.
  assert.match(proxy, /new NextResponse\(refusalPage\(refused\.message\)/);
  assert.doesNotMatch(proxy, /NextResponse\.rewrite\(/);
});

test("the refusal page names the setting and the folder, escaped", () => {
  const html = refusalPage(refused.message);
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes(refused.message.replace(/'/g, "&#39;")), "the full message, as text");
  assert.match(html, /CAREER_OPS_ROOT points inside a Claude Code plugin install/);
  // Every markup character in the message arrives as an entity, so the exact
  // escaped text is present and the raw text is not.
  const raw = `/tmp/<b class="x">'&'</b>`;
  const hostile = refusalPage(`CAREER_OPS_ROOT points inside (${raw})`);
  assert.ok(hostile.includes("/tmp/&#60;b class=&#34;x&#34;&#62;&#39;&#38;&#39;&#60;/b&#62;"), "escaped as entities");
  assert.ok(!hostile.includes(raw), "the raw markup is not in the page");
});
