// An AI search whose CLI failed is never shown as a search that finished.
//
// /api/explore/ai sent the CLI's text as plain text and closed the stream when
// the CLI was gone, whatever its exit code. A CLI that stopped with an error
// after one offer ended like one that had no more to find, so Explore said
// "1 candidate found." A CLI at its usage limit wrote nothing, and Explore said
// "No public matches — yet." over a search that never ran.
//
// The route now sends the assistant's event stream (#10357): "text" for what
// the AI wrote, "notice" for the route's own lines, and one last "complete"
// event with `failed`. The first half drives the real request handler with a
// stand-in CLI, a Node child that plays Claude Code's stream-json. The second
// half runs Explore's own discoverAI on such streams.
//
// Run (from web/, as `npm test` does):  node --experimental-strip-types --test tests/lib/explore-ai-failed-tool.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { readAssistantStream } from "../../src/lib/assistant-stream.mjs";
import { isAbortError, isScannerMissing } from "../../src/lib/explore-error.mjs";

const cliStub = `export const resolveCliOrFallback = () => ({ spec: { id: globalThis.__exploreCli, name: "Fixture CLI", args: (p) => ["-p", p] }, binPath: "/fixture/never-run", substitutedFrom: null });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
// The stand-in CLI is this Node binary running the script the test chose, so
// the route sees a real exit code, signal and close. No script: a binary that
// does not exist, for the launch error.
const spawnStub = `
import { spawn } from "node:child_process";
export function spawnHeadlessCli(bin, args, options) {
  const script = globalThis.__exploreTool;
  const child = script
    ? spawn(process.execPath, ["-e", script], { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(options.cwd + "/no-such-cli", [], { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
  globalThis.__exploreChild = child;
  return child;
}`;
// The stand-in has no --help for the probe of Codex's flags to read.
const probe = new URL("../../src/lib/cli-fencing-probe.mjs", import.meta.url).href;
const probeStub = `export * from ${JSON.stringify(probe)};
export const codexFencingSupported = async () => true;`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({ "@/lib/clis": cliStub, "@/lib/spawn-cli.mjs": spawnStub, "@/lib/cli-fencing-probe.mjs": probeStub })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/explore/ai/route.ts");
const { makeAiStreamParser } = await import("../../src/lib/explore-ai.ts");

const WEB = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const OFFER = { url: "https://jobs.example.test/platform-1", title: "Platform Engineer", company: "Acme", location: "Remote", source: "ai-search", why: "fits" };
const ENVELOPE = `<<offer:${JSON.stringify(OFFER)}>>\n`;

// What Claude Code prints with --output-format stream-json: text deltas while
// it writes, and a result line when it ends. A failure is a result with
// is_error and the reason, usually with exit code 1.
const TOOL = `
const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const delta = (text) => say({ type: "stream_event", event: { type: "content_block_delta", delta: { text } } });
const result = (text, failed) => say({ type: "result", subtype: "success", is_error: failed, result: text });
const offer = () => delta(${JSON.stringify(ENVELOPE)});
const wait = () => setInterval(() => {}, 1000);
`;
const tool = (body) => `${TOOL}${body}`;

/** Point the route at an empty data root and choose what the stand-in CLI does, and which CLI it stands for. */
function useTool(t, script, cli = "claude") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-explore-ai-failed-"));
  fs.mkdirSync(path.join(root, "modes"));
  fs.writeFileSync(path.join(root, "modes", "_profile.md"), "# Profile\nTarget: platform roles in fictional cities.\n");
  const saved = Object.fromEntries(["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE", "CAREER_OPS_DATA_DIR"].map((key) => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = path.dirname(WEB);
  globalThis.__exploreTool = script;
  globalThis.__exploreCli = cli;
  t.after(() => {
    globalThis.__exploreChild?.kill("SIGKILL");
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete globalThis.__exploreTool;
    delete globalThis.__exploreCli;
    delete globalThis.__exploreChild;
    fs.rmSync(root, { recursive: true, force: true });
  });
}

/** Run one search. `onText` is called once, when the AI's first text arrives. */
async function search(onText) {
  const response = await POST(new Request("http://fixture.invalid/api/explore/ai", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "platform roles", cliId: globalThis.__exploreCli }),
  }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/x-ndjson/);
  const events = [];
  let told = false;
  for await (const event of readAssistantStream(response.body)) {
    events.push(event);
    if (event.type === "text" && !told) {
      told = true;
      onText?.();
    }
  }
  return {
    text: events.filter((event) => event.type === "text").map((event) => event.text).join(""),
    notices: events.filter((event) => event.type === "notice").map((event) => event.text).join(""),
    last: events.at(-1),
  };
}
const failedWith = (reason) => ({ type: "complete", text: `[Fixture CLI: search incomplete — ${reason}]`, failed: true });

test("a search that ran to its end closes with a complete event that is not failed", async (t) => {
  useTool(t, tool(`delta("Searching two boards.\\n"); offer(); result("done", false);`));
  const { text, last } = await search();
  assert.equal(text, `Searching two boards.\n${ENVELOPE}`);
  assert.deepEqual(last, { type: "complete", text: " ", failed: false });
});

test("a CLI that exits with an error after one offer is reported as failed, with the offer kept", async (t) => {
  useTool(t, tool(`delta("I looked at one board so far.\\n"); offer(); process.exitCode = 1;`));
  const { text, last } = await search();
  assert.equal(text, `I looked at one board so far.\n${ENVELOPE}`);
  assert.deepEqual(last, failedWith("exited with code 1"));
});

test("the reason the CLI gave is passed on, also when it wrote nothing else", async (t) => {
  useTool(t, tool(`result("You've hit your limit · resets 3pm", true); process.exitCode = 1;`));
  const { text, last } = await search();
  assert.equal(text, "");
  assert.deepEqual(last, failedWith("You've hit your limit · resets 3pm"));
  assert.doesNotMatch(last.text, /authenticated/, "the CLI gave its reason, so the sign-in is not blamed");
});

test("an error result counts even when the CLI exits with code 0", async (t) => {
  useTool(t, tool(`offer(); result("API Error: 529 Overloaded", true);`));
  const { text, last } = await search();
  assert.equal(text, ENVELOPE);
  assert.deepEqual(last, failedWith("API Error: 529 Overloaded"));
});

test("an error result without a newline after it is still read", async (t) => {
  useTool(t, tool(`process.stdout.write(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }));`));
  assert.deepEqual((await search()).last, failedWith("error_max_turns"));
});

test("a CLI that is killed is reported as failed, with what it found", async (t) => {
  useTool(t, tool(`offer(); wait();`));
  const { text, last } = await search(() => globalThis.__exploreChild.kill("SIGKILL"));
  assert.equal(text, ENVELOPE);
  assert.deepEqual(last, failedWith("terminated by SIGKILL"));
});

test("a search stopped at the time limit says so", async (t) => {
  // The search has eight minutes. Keep that timer's callback instead of waiting.
  let timeUp;
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms === 480_000) timeUp = fn;
    return realSetTimeout(fn, ms, ...args);
  });
  useTool(t, tool(`offer(); wait();`));
  const { text, last } = await search(() => timeUp());
  assert.equal(text, ENVELOPE);
  assert.deepEqual(last, failedWith("timed out after 8 minutes"));
});

test("a CLI that cannot be started is reported as failed", async (t) => {
  useTool(t, null);
  const { text, last } = await search();
  assert.equal(text, "");
  assert.equal(last.failed, true);
  assert.match(last.text, /^\[Fixture CLI: search incomplete — error launching Fixture CLI: .*ENOENT/);
});

test("the sign-in is only asked about when the CLI ended cleanly without a word", async (t) => {
  useTool(t, tool(""));
  assert.deepEqual((await search()).last, failedWith("no output. Is the CLI authenticated?"));
});

test("a line the CLI writes to stderr is a notice, never the AI's text", async (t) => {
  useTool(t, tool(`process.stderr.write("fatal error near " + ${JSON.stringify(ENVELOPE)}); process.exitCode = 1;`));
  const { text, notices, last } = await search();
  assert.equal(text, "", "an offer-shaped stderr line is not sent as the AI's text");
  assert.match(notices, /fatal error near <<offer:/);
  assert.deepEqual(last, failedWith("exited with code 1"));
});

// Codex prints nothing the route passes on. Its answer is the file it is told
// to write, final-response.txt in its own working folder.
const CODEX_ANSWER = `require("node:fs").writeFileSync("final-response.txt", ${JSON.stringify(ENVELOPE)});`;

test("a Codex run that exits with an error after its answer keeps the answer and is marked incomplete", async (t) => {
  useTool(t, `${CODEX_ANSWER} process.exitCode = 3;`, "codex");
  const { text, last } = await search();
  assert.equal(text, ENVELOPE.trim());
  assert.deepEqual(last, failedWith("exited with code 3"));
});

test("a Codex run that fails without an answer says so, and its stderr stays on the server", async (t) => {
  t.mock.method(console, "error", () => {});
  useTool(t, `process.stderr.write("fatal: the whole prompt, as Codex echoes it"); process.exitCode = 3;`, "codex");
  const { text, notices, last } = await search();
  assert.equal(text, "");
  assert.doesNotMatch(notices, /the whole prompt/);
  assert.deepEqual(last, failedWith("exited with code 3; diagnostic output captured"));
});

test("a Codex run that ends cleanly without an answer is not a search that found nothing", async (t) => {
  useTool(t, tool(""), "codex");
  assert.deepEqual((await search()).last, failedWith("no final output from Codex"));
});

test("a Codex run that finished closes like any other", async (t) => {
  useTool(t, CODEX_ANSWER, "codex");
  const { text, last } = await search();
  assert.equal(text, ENVELOPE.trim());
  assert.deepEqual(last, { type: "complete", text: " ", failed: false });
});

// ── The page ────────────────────────────────────────────────────────────────

const lines = (...events) => events.map((event) => JSON.stringify(event) + "\n").join("");
const textEvent = (text) => ({ type: "text", text, failed: false });
const DONE = { type: "complete", text: " ", failed: false };
const FAILED = { type: "complete", text: "[Claude Code: search incomplete — API Error: 529 Overloaded]", failed: true };

// Explore's own discoverAI callback, taken from the provider and run with
// stand-ins for React's setters, so the test sees what a user would.
async function discover(wire, before = {}) {
  const provider = fs.readFileSync(path.join(WEB, "src", "components", "explore", "explore-provider.tsx"), "utf8");
  const source = /const discoverAI = useCallback\((async [\s\S]*?\n  \}), \[\]\);/.exec(provider)?.[1];
  assert.ok(source, "discoverAI changed shape; update this test");
  const seen = { phase: "idle", offers: [], partial: false, error: null, trace: [], ...before };
  const set = (key) => (next) => { seen[key] = typeof next === "function" ? next(seen[key]) : next; };
  const stubs = {
    runningRef: { current: false },
    aiIntentRef: { current: "platform roles" },
    runs: { current: { start: () => 1, owns: () => true } },
    localStorage: { getItem: () => JSON.stringify({ cliId: "claude" }) },
    // The reveal animation ends in "results".
    window: { setTimeout: (fn) => fn() },
    fetch: async () => new Response(wire),
    setPhase: set("phase"), setOffers: set("offers"), setPartial: set("partial"), setError: set("error"), setAiTrace: set("trace"),
    setEmployerOutcome: () => {}, setMatchCount: () => {}, setAiCost: () => {}, setScannerMissing: () => {}, setStatus: () => {},
    msg: (text) => text, msgN: (count, one, other) => (count === 1 ? one : other), rawMsg: (text) => text || null,
    aiToParams: () => "", writeSearchUrl: () => {},
    makeAiStreamParser, readAssistantStream, isAbortError, isScannerMissing,
  };
  const code = stripTypeScriptTypes(`const run = ${source};`);
  await new Function(...Object.keys(stubs), `${code}\nreturn run;`)(...Object.values(stubs))();
  return { phase: seen.phase, offers: seen.offers.length, partial: seen.partial, error: seen.error };
}

test("Explore shows a finished search as before", async () => {
  assert.deepEqual(await discover(lines(textEvent(`Searching.\n${ENVELOPE}`), DONE)), { phase: "results", offers: 1, partial: false, error: null });
  assert.deepEqual(await discover(lines(textEvent("Nothing public matched.\n"), DONE)), { phase: "empty-loose", offers: 0, partial: false, error: null });
});

test("Explore says the search failed, not that nothing matched, when the CLI failed before any offer", async () => {
  assert.deepEqual(await discover(lines(FAILED)), { phase: "failed", offers: 0, partial: false, error: FAILED.text });
});

test("Explore keeps the offers of a failed search and marks the list incomplete, with the reason", async () => {
  assert.deepEqual(await discover(lines(textEvent(ENVELOPE), FAILED)), { phase: "results", offers: 1, partial: true, error: FAILED.text });
});

test("Explore reads an offer that arrives in two text events", async () => {
  const half = ENVELOPE.length >> 1;
  assert.deepEqual(await discover(lines(textEvent(ENVELOPE.slice(0, half)), textEvent(ENVELOPE.slice(half)), DONE)), { phase: "results", offers: 1, partial: false, error: null });
});

test("Explore does not take a stream that was cut off for a finished search", async () => {
  const CUT_OFF = "The search was cut off before it finished.";
  assert.deepEqual(await discover(lines(textEvent(ENVELOPE))), { phase: "results", offers: 1, partial: true, error: CUT_OFF });
  assert.deepEqual(await discover(lines(textEvent("Searching.\n"))), { phase: "failed", offers: 0, partial: false, error: CUT_OFF });
  assert.deepEqual(await discover("not an event\n"), { phase: "failed", offers: 0, partial: false, error: CUT_OFF });
});

test("a search that finished clears the mark an earlier, unfinished search left", async () => {
  const unfinished = { partial: true, error: FAILED.text };
  assert.deepEqual(await discover(lines(textEvent(ENVELOPE), DONE), unfinished), { phase: "results", offers: 1, partial: false, error: null });
});

test("Explore marks the list incomplete when the request is interrupted after an offer", async () => {
  // An error drops what is still queued, so the offer is read first.
  let sent = false;
  const interrupted = new ReadableStream({
    pull(controller) {
      if (sent) return controller.error(new DOMException("The operation was aborted.", "AbortError"));
      sent = true;
      controller.enqueue(new TextEncoder().encode(lines(textEvent(ENVELOPE))));
    },
  }, { highWaterMark: 0 });
  assert.deepEqual(await discover(interrupted), { phase: "results", offers: 1, partial: true, error: null });
});

test("Explore never reads an offer out of a notice", async () => {
  const notice = { type: "notice", text: `\n[Claude Code] fatal error near ${ENVELOPE}`, failed: false };
  assert.deepEqual(await discover(lines(notice, DONE)), { phase: "empty-loose", offers: 0, partial: false, error: null });
});
