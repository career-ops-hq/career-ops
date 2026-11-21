// Tests for the server-side JD prefetch that runs before an evaluate worker.
//
// Run:  node --test tests/lib/jd-prefetch.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { prefetchJd, postingUrlFrom, isTruncatedJd, MIN_PREFETCH_JD_CHARS } from "../../src/lib/jd-prefetch.mjs";

const JD = "Responsibilities include building and operating services. ".repeat(20);
const ok = (stdout) => async () => ({ code: 0, stdout, timedOut: false, spawnFailed: false });

test("postingUrlFrom accepts http(s) URLs only", () => {
  assert.equal(postingUrlFrom("https://careers.example.com/job/1"), "https://careers.example.com/job/1");
  assert.equal(postingUrlFrom("  http://example.com/j  "), "http://example.com/j");
  for (const bad of ["018", "local:jds/acme.md", "file:///etc/passwd", "javascript:alert(1)", "", null, undefined, 7]) {
    assert.equal(postingUrlFrom(bad), null, String(bad));
  }
});

test("prefetchJd runs fetch-jd with the URL as a single argv entry and returns the text", async () => {
  const seen = [];
  const jd = await prefetchJd("https://careers.example.com/job/1?x=1&y=$(id)", async (script, args) => {
    seen.push([script, args]);
    return { code: 0, stdout: `${JD}\n`, timedOut: false, spawnFailed: false };
  });
  assert.equal(jd.text, JD.trim());
  assert.equal(jd.closedEvidence, null);
  assert.deepEqual(seen, [["read-known-jd", ["--request", "-"]], ["fetch-jd", ["https://careers.example.com/job/1?x=1&y=$(id)"]]]);
});

test("prefetchJd does not run anything for a non-URL input", async () => {
  let called = false;
  assert.equal((await prefetchJd("018", async () => { called = true; return { code: 0, stdout: JD }; })).text, null);
  assert.equal(called, false);
});

test("prefetchJd returns null on a miss, so the worker falls back to WebFetch", async () => {
  const url = "https://careers.example.com/job/1";
  assert.equal((await prefetchJd(url, async () => ({ code: 1, stdout: "" }))).text, null);
  assert.equal((await prefetchJd(url, async () => ({ code: 0, stdout: JD, timedOut: true }))).text, null);
  assert.equal((await prefetchJd(url, async () => ({ code: -1, stdout: "", spawnFailed: true }))).text, null);
});

test("prefetchJd refuses a stub shorter than the floor", async () => {
  const url = "https://careers.example.com/job/1";
  assert.equal((await prefetchJd(url, ok("x".repeat(MIN_PREFETCH_JD_CHARS - 1)))).text, null);
  assert.ok((await prefetchJd(url, ok("x".repeat(MIN_PREFETCH_JD_CHARS)))).text);
});

test("prefetchJd never throws", async () => {
  assert.deepEqual(await prefetchJd("https://careers.example.com/job/1", async () => { throw new Error("boom"); }), { text: null, closedEvidence: null });
});

test("prefetchJd carries a closed posting (fetch-jd exit 3) instead of treating it as a plain miss", async () => {
  const url = "https://careers.example.com/job/1";
  const closed = await prefetchJd(url, async () => ({ code: 3, stdout: "CLOSED_POSTING JobPosting validThrough 2026-10-01T00:00:00Z" }));
  assert.deepEqual(closed, { text: null, closedEvidence: "JobPosting validThrough 2026-10-01T00:00:00Z" });
});

test("prefetchJd accepts closure evidence that contains a newline", async () => {
  const out = await prefetchJd("https://careers.example.com/job/1", async () => ({ code: 3, stdout: "CLOSED_POSTING page text: line one\nline two" }));
  assert.equal(out.closedEvidence, "page text: line one\nline two");
});

test("isTruncatedJd spots the cut notice and nothing else", () => {
  assert.equal(isTruncatedJd("text\n\n[Job description truncated here: the posting is longer than 20000 characters. This text is NOT the complete job description.]"), true);
  assert.equal(isTruncatedJd("a full description"), false);
  assert.equal(isTruncatedJd(null), false);
});

test("prefetchJd ignores an exit 3 whose output is not the closed-posting line", async () => {
  const url = "https://careers.example.com/job/1";
  assert.deepEqual(await prefetchJd(url, async () => ({ code: 3, stdout: "something else" })), { text: null, closedEvidence: null });
  assert.deepEqual(await prefetchJd(url, async () => ({ code: 3, stdout: "" })), { text: null, closedEvidence: null });
});

test("prefetchJd does not start when the request is already aborted, and passes the signal to the child", async () => {
  const url = "https://careers.example.com/job/1";
  const aborted = AbortSignal.abort();
  let ran = false;
  assert.deepEqual(await prefetchJd(url, async () => { ran = true; return { code: 0, stdout: JD }; }, aborted), { text: null, closedEvidence: null });
  assert.equal(ran, false);

  const controller = new AbortController();
  const received = [];
  await prefetchJd(url, async (_s, _a, opts) => { received.push(opts?.signal); return { code: 0, stdout: JD }; }, controller.signal);
  assert.equal(received.length, 2);
  assert.equal(received[0], received[1], "the native and page reads share one timeout/abort budget");
  controller.abort();
  assert.ok(received[0].aborted, "the run must be able to kill the child on abort");
});

const ATS_URL = "https://jobs.ashbyhq.com/fictional/11111111-1111-4111-8111-111111111111";
function nativePacket(result, url = ATS_URL) {
  return JSON.stringify({ version: 2, originalURL: url, sourcePostingURL: url, textCap: 20_000, result });
}

test("prefetchJd supplies structured JSON stdin and uses the native result without a second read", async () => {
  const calls = [];
  const result = await prefetchJd(ATS_URL, async (script, args, opts) => {
    calls.push({ script, args, input: opts.input, maxBuffer: opts.maxBuffer });
    return { code: 0, stdout: nativePacket({ url: ATS_URL, title: "Fictional engineer", text: JD }) };
  });
  assert.deepEqual(calls, [{ script: "read-known-jd", args: ["--request", "-"], input: JSON.stringify({ url: ATS_URL }), maxBuffer: 128 * 1024 }]);
  assert.deepEqual(result, { text: "Fictional engineer\n\n" + JD.trim(), closedEvidence: null });
});

test("a native miss falls back to guarded page-only reading, preserving closure", async () => {
  const calls = [];
  const result = await prefetchJd(ATS_URL, async (script, args) => {
    calls.push([script, args]);
    return script === "read-known-jd" ? { code: 0, stdout: nativePacket(null) } : { code: 3, stdout: "CLOSED_POSTING HTTP 410" };
  });
  assert.deepEqual(calls, [["read-known-jd", ["--request", "-"]], ["fetch-jd", [ATS_URL, "--page-only"]]]);
  assert.deepEqual(result, { text: null, closedEvidence: "HTTP 410" });
});

test("a complete native JD exactly at the text cap remains usable", async () => {
  const jd = "x".repeat(20_000);
  const calls = [];
  const result = await prefetchJd(ATS_URL, async script => {
    calls.push(script);
    return { code: 0, stdout: nativePacket({ url: ATS_URL, title: "Fictional engineer", text: jd }) };
  });
  assert.deepEqual(calls, ["read-known-jd"]);
  assert.deepEqual(result, { text: "Fictional engineer\n\n" + jd, closedEvidence: null });
});

test("a capped native JD stops the route instead of falling back or scoring partial text", async () => {
  const calls = [];
  const result = await prefetchJd(ATS_URL, async script => {
    calls.push(script);
    return { code: 0, stdout: nativePacket({ url: ATS_URL, title: "Fictional engineer", text: "x".repeat(20_000) + "…" }) };
  });
  assert.deepEqual(calls, ["read-known-jd"]);
  assert.ok(isTruncatedJd(result.text));
});

test("a packet for a different posting is not used", async () => {
  const out = await prefetchJd(ATS_URL, async script => script === "read-known-jd"
    ? { code: 0, stdout: nativePacket({ url: ATS_URL, title: "Wrong posting", text: JD }, "https://example.test/other") }
    : { code: 1, stdout: "" });
  assert.deepEqual(out, { text: null, closedEvidence: null });
});

test("LinkedIn retains precedence: the backend starts neither reader", async () => {
  let ran = false;
  const out = await prefetchJd("https://uk.LinkedIn.com./jobs/123", async () => { ran = true; return { code: 0, stdout: JD }; });
  assert.deepEqual(out, { text: null, closedEvidence: null });
  assert.equal(ran, false);
});

test("aborting during the native read prevents the page fallback", async () => {
  const controller = new AbortController();
  const calls = [];
  const res = await prefetchJd(ATS_URL, async script => {
    calls.push(script);
    controller.abort();
    return { code: 0, stdout: nativePacket(null) };
  }, controller.signal);
  assert.deepEqual(calls, ["read-known-jd"]);
  assert.deepEqual(res, { text: null, closedEvidence: null });
});

test("prefetchJd retries with --visible after a plain miss, so a blocked WebFetch is not the only reader (#7507)", async () => {
  const url = "https://careers.example.com/job/1";
  const seen = [];
  const out = await prefetchJd(url, async (script, args) => {
    seen.push(args);
    return args.includes("--visible") ? { code: 0, stdout: JD } : { code: 1, stdout: "" };
  });
  assert.equal(out.text, JD.trim());
  assert.deepEqual(seen, [[url], [url, "--visible"]]);
});

test("prefetchJd does not retry after a timeout, a spawn failure or a closed posting", async () => {
  const url = "https://careers.example.com/job/1";
  for (const res of [{ code: 1, stdout: "", timedOut: true }, { code: -1, stdout: "", spawnFailed: true }, { code: 3, stdout: "CLOSED_POSTING gone" }]) {
    let calls = 0;
    await prefetchJd(url, async () => { calls += 1; return res; });
    assert.equal(calls, 1);
  }
});

test("prefetchJd stays a miss when the --visible retry also misses", async () => {
  const out = await prefetchJd("https://careers.example.com/job/1", async () => ({ code: 1, stdout: "" }));
  assert.deepEqual(out, { text: null, closedEvidence: null });
});
