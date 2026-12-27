// Tests for the headless claude invocation — per-kind tool scopes and argv (#2185).
//
// These assert on exported VALUES and on the built command line, never on
// route.ts's source text — claude-invocation.mjs's header lists the five ways
// source-text versions of this guard were defeated. Value assertions cannot rot
// that way, so each case below pins a capability rather than a spelling.
//
// Run:  node --test tests/lib/claude-invocation.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import {
  TOOL_SCOPES,
  WRITE_CAPABLE_TOOLS,
  toolScopeFor,
  grantsWriteCapability,
  claudeCliArgs,
  addDirArgs,
  argValue,
  toolNames,
} from "../../src/lib/claude-invocation.mjs";
import { codeRootAddDir } from "../../src/lib/core/code-root.mjs";
import { SECRET_READ_DENY, grantWithSecretDeny, plannerSecretDeny } from "../../src/lib/apply/planner-secret-deny.mjs";
import { fenceArgs } from "../../src/lib/cli-fencing.mjs";
// KNOWN_KINDS lives with the policy both CLIs read, not on Claude's path (#2507).
import { CAPS, KNOWN_KINDS, capabilitiesFor } from "../../src/lib/worker-capabilities.mjs";

test("toolScopeFor: pdf gets no write-capable tool at all", () => {
  // Given the pdf kind, whose agent only tailors content and emits it inline
  // When resolving its tool scope
  const scope = toolScopeFor("pdf");

  // Then nothing that can write reaches the allow list...
  for (const tool of WRITE_CAPABLE_TOOLS) {
    assert.ok(!toolNames(scope.allowed).includes(tool), `pdf must not allow ${tool}`);
  }
  // ...and EVERY write-capable tool is explicitly denied, not merely omitted.
  // Derived from WRITE_CAPABLE_TOOLS on purpose: hand-listing three of them let
  // MultiEdit through, denied only by absence from the allow list, which
  // --permission-mode acceptEdits is precisely designed to paper over.
  const denied = toolNames(scope.disallowed);
  for (const tool of WRITE_CAPABLE_TOOLS) {
    assert.ok(denied.includes(tool), `pdf must explicitly deny ${tool}`);
  }
});

test("toolScopeFor: NO kind leaves a write-capable tool merely unmentioned", () => {
  // Given --permission-mode acceptEdits auto-approves edit tools, a write tool that
  // is neither allowed nor denied is reachable. This once shipped: the persisting
  // scope's deny list was hand-written and omitted MultiEdit, and the freeze only
  // probed pdf, so nothing caught it.
  for (const kind of [...KNOWN_KINDS, "some-future-kind"]) {
    const scope = toolScopeFor(kind);
    const allowed = toolNames(scope.allowed);
    const denied = toolNames(scope.disallowed);

    // Then every write-capable tool is in exactly one of the two lists
    for (const tool of WRITE_CAPABLE_TOOLS) {
      assert.ok(
        allowed.includes(tool) || denied.includes(tool),
        `${kind}: ${tool} is neither allowed nor denied — acceptEdits may auto-approve it`,
      );
    }
  }
});

test("toolScopeFor: pdf can still read what it needs to tailor", () => {
  // Given pdf must read modes/pdf.md, cv.md, profile.yml, the report and template
  // When resolving its tool scope
  const allowed = toolNames(toolScopeFor("pdf").allowed);

  // Then removing write access has not removed read access
  for (const tool of ["Read", "Glob", "Grep"]) {
    assert.ok(allowed.includes(tool), `pdf must allow ${tool}`);
  }
});

test("toolScopeFor: research is read-only too, but is NOT pdf's scope", () => {
  // Given both are read-only, yet they differ on the other axis: research fetches
  // ("use WebFetch for URLs") and pdf reads local files only. They shared one
  // scope until the network axis was wired up, which is exactly how pdf came to
  // declare network:false while still being handed WebFetch on Claude (#2507).
  const research = toolScopeFor("research");
  const pdf = toolScopeFor("pdf");

  // Then neither can write...
  assert.equal(grantsWriteCapability(research), false);
  assert.equal(grantsWriteCapability(pdf), false);
  // ...and they are deliberately different arms, not one shared read-only arm.
  assert.equal(research, TOOL_SCOPES.networkReadOnly);
  assert.equal(pdf, TOOL_SCOPES.localReadOnly);
  assert.notEqual(research, pdf);

  // Assert the CONTENTS, not just which object was selected. Identity alone would
  // still pass if TOOL_SCOPES.networkReadOnly lost WebFetch or localReadOnly
  // gained it — a regression on precisely the axis this test exists to protect.
  assert.ok(toolNames(research.allowed).includes("WebFetch"), "research fetches its target");
  assert.ok(!toolNames(pdf.allowed).includes("WebFetch"), "pdf reads local files only");
  assert.ok(!toolNames(pdf.allowed).includes("WebSearch"), "pdf reads local files only");

  // And the same through the shipped argv, since that is what actually reaches
  // the CLI — a scope is only as good as the command line built from it.
  assert.ok(
    toolNames(argValue(claudeCliArgs({ kind: "research", prompt: "x" }), "--allowedTools")).includes("WebFetch"),
    "research must be GRANTED WebFetch in the shipped argv — the flattened argv also contains it when it is denied",
  );
  assert.ok(!toolNames(argValue(claudeCliArgs({ kind: "pdf", prompt: "x" }), "--allowedTools")).includes("WebFetch"));
});

test("toolScopeFor: an unknown kind falls back to the narrowest scope", () => {
  // Given a kind nobody has taught this map about, including inherited property
  // names. Note this case CANNOT catch a regression to a bare
  // `KIND_CAPABILITIES[kind]` on its own: destructuring {writes, network} off the
  // resulting function yields undefined for both, which is falsy, so the scope
  // still lands here by accident (verified by mutation). The discriminating
  // assertion is record identity, in worker-capabilities.test.mjs; this one pins
  // the scope that a correct capabilitiesFor must produce.
  for (const kind of ["some-future-kind", "constructor", "toString", "valueOf", "__proto__"]) {
    // When resolving its scope
    const scope = toolScopeFor(kind);

    // Then it is the NARROWEST scope — no write tool and no network tool. Granting
    // either to a worker nobody has classified is the unrecoverable mistake here,
    // and the fallback must be the strictest arm, not merely a non-writing one.
    assert.equal(scope, TOOL_SCOPES.localReadOnly, `${kind} must fall back to the narrowest scope`);
  }
});

test("toolScopeFor: evaluate gets no write-capable tool", () => {
  const scope = toolScopeFor("evaluate");
  const allowed = toolNames(scope.allowed);
  const denied = toolNames(scope.disallowed);
  for (const tool of WRITE_CAPABLE_TOOLS) {
    assert.ok(!allowed.includes(tool), `evaluate must not allow ${tool}`);
    assert.ok(denied.includes(tool), `evaluate must explicitly deny ${tool}`);
  }
  assert.equal(grantsWriteCapability(scope), false, "evaluate must not grant write");
  assert.ok(allowed.includes("WebFetch"), "evaluate still fetches the posting");
});


test("toolScopeFor: fix-portal keeps Write and Bash on purpose", () => {
  // Given this kind genuinely runs verify-portals.mjs and edits portals.yml
  const allowed = toolNames(toolScopeFor("fix-portal").allowed);

  // Then it retains write access — tracker merge / pdf generation live in the
  // backend, not this scope; removing fix-portal's grant is a deliberate act
  assert.ok(allowed.includes("Write"), "fix-portal needs Write");
  assert.ok(allowed.includes("Bash"), "fix-portal needs Bash");
});

test("toolScopeFor: every kind blocks sub-agents", () => {
  // Given Task spawns sub-agents (runaway cost) and is never wanted here
  for (const kind of KNOWN_KINDS) {
    // Then it is denied for all of them
    assert.ok(toolNames(toolScopeFor(kind).disallowed).includes("Task"), `${kind} must deny Task`);
  }
});

test("grantsWriteCapability: sees through parameterized specifiers", () => {
  // Given Claude Code's parameterized forms, which an exact-token comparison
  // reads as unknown tools and waves through
  for (const allowed of ["Read,Bash(node x.mjs:*),Glob", "Read,Write(output/*)", "Read,Edit(*)"]) {
    // When asking whether the scope grants a write
    // Then the argument is stripped before comparing, so it is caught
    assert.equal(grantsWriteCapability({ allowed, disallowed: "" }), true, allowed);
  }
});

test("toolNames: strips specifier arguments and blank entries", () => {
  // Given a flag value with specifiers, padding and a trailing comma
  // When splitting it into bare tool names
  // Then each entry is a plain tool name
  assert.deepEqual(toolNames("Read, Bash(node x:*) ,Edit(src/**),"), ["Read", "Bash", "Edit"]);
  assert.deepEqual(toolNames(undefined), []);
});

test("grantsWriteCapability: catches Bash and MultiEdit, not just Write/Edit", () => {
  // Given the exact scopes that slipped past the old source-regex guard
  // When asking whether each grants a way to write
  // Then all of them are caught — Bash because `sh -c` writes, MultiEdit because
  // a word-boundary match on "Edit" cannot see it
  assert.equal(grantsWriteCapability({ allowed: "Read,Bash,Glob", disallowed: "" }), true);
  assert.equal(grantsWriteCapability({ allowed: "Read,MultiEdit,Glob", disallowed: "" }), true);
  assert.equal(grantsWriteCapability({ allowed: "Read,NotebookEdit", disallowed: "" }), true);
  assert.equal(grantsWriteCapability({ allowed: "Read,Write", disallowed: "" }), true);

  // And a genuinely read-only scope is not a false positive
  assert.equal(grantsWriteCapability(TOOL_SCOPES.localReadOnly), false);
});

test("grantsWriteCapability: a substring of a tool name is not a match", () => {
  // Given a hypothetical future read-only tool whose name contains a write tool's
  // name as a substring, listed exactly
  // When checking it
  // Then matching is per-tool-token, so it is not mistaken for write access
  assert.equal(grantsWriteCapability({ allowed: "Read,WriteupPreview", disallowed: "" }), false);
});

// ── claudeCliArgs ──
//
// The scope only matters as it reaches the CLI. These assert the built command
// line, which is what a guard must inspect: three earlier source-text guards were
// each defeated by rewriting the call site while the values stayed correct.

test("claudeCliArgs: the pdf command line grants no write-capable tool", () => {
  // Given a pdf run
  const args = claudeCliArgs({ kind: "pdf", prompt: "tailor it" });

  // When reading the tool flags back off the argv
  const allowed = argValue(args, "--allowedTools");
  const disallowed = argValue(args, "--disallowedTools");

  // Then what actually ships grants no write, and denies each one by name
  assert.equal(grantsWriteCapability({ allowed, disallowed }), false, `allowed=${allowed}`);
  for (const tool of WRITE_CAPABLE_TOOLS) {
    assert.ok(toolNames(disallowed).includes(tool), `pdf argv must deny ${tool}`);
  }
});

test("claudeCliArgs: loads no MCP servers", () => {
  // Given MCP tools would appear in neither the allow nor the deny list, so a
  // write tool arriving from the user's MCP config would be invisible to every
  // check here
  const args = claudeCliArgs({ kind: "pdf", prompt: "x" });

  // Then MCP config is locked down for pdf
  assert.ok(args.includes("--strict-mcp-config"), "pdf argv must pass --strict-mcp-config");
  assert.ok(!args.includes("--mcp-config"), "no MCP server may be loaded");
});

test("claudeCliArgs: MCP is locked for non-writing kinds, kept for writing ones", () => {
  // A deny list describes only native tools. Without --strict-mcp-config a
  // user's MCP server could hand a writes:false worker a write tool.
  // evaluate no longer writes, so it is locked with pdf and research.
  const nonWriting = KNOWN_KINDS.filter((k) => !capabilitiesFor(k).writes);
  const writing = KNOWN_KINDS.filter((k) => capabilitiesFor(k).writes);
  assert.ok(nonWriting.includes("evaluate"), "evaluate must be in the locked set");
  assert.deepEqual(writing, ["fix-portal"]);

  for (const kind of nonWriting) {
    assert.ok(
      claudeCliArgs({ kind, prompt: "x" }).includes("--strict-mcp-config"),
      `${kind} declares writes:false, so its tool list must describe everything it can reach`,
    );
  }
  for (const kind of writing) {
    assert.ok(
      !claudeCliArgs({ kind, prompt: "x" }).includes("--strict-mcp-config"),
      `${kind} writes by design, so its MCP servers stay available`,
    );
  }
});


test("claudeCliArgs: carries the prompt and the streaming flags", () => {
  // Given any run
  const args = claudeCliArgs({ kind: "pdf", prompt: "PROMPT-BODY" });

  // Then the prompt is passed with -p and the stream-json transport is intact —
  // the route parses that stream, so a change here breaks it silently
  assert.equal(argValue(args, "-p"), "PROMPT-BODY");
  assert.equal(argValue(args, "--output-format"), "stream-json");
  assert.ok(args.includes("--include-partial-messages"));
  // acceptEdits is load-bearing for this module's "denied by name, not by
  // omission" argument: it auto-approves edit tools, so a write tool that is
  // merely absent from the allow list would still be reachable.
  assert.equal(argValue(args, "--permission-mode"), "acceptEdits");
});

test("claudeCliArgs: evaluate command line grants no write-capable tool", () => {
  // Given an evaluation, whose agent only scores and emits the report inline
  const args = claudeCliArgs({ kind: "evaluate", prompt: "x" });
  const allowed = argValue(args, "--allowedTools");
  const disallowed = argValue(args, "--disallowedTools");

  // Then what actually ships grants no write, and denies each one by name
  assert.equal(grantsWriteCapability({ allowed, disallowed }), false, `allowed=${allowed}`);
  for (const tool of WRITE_CAPABLE_TOOLS) {
    assert.ok(toolNames(disallowed).includes(tool), `evaluate argv must deny ${tool}`);
  }
});

test("argValue: absent or dangling flags yield an empty string, not a crash", () => {
  // Given argv missing the flag, or ending on it
  // Then reading it back is safe — a guard must not throw on malformed argv
  assert.equal(argValue(["-p", "x"], "--allowedTools"), "");
  assert.equal(argValue(["--allowedTools"], "--allowedTools"), "");
});

test("claudeCliArgs: --add-dir names the code root only when one is given", () => {
  // Given a split-root install, whose worker runs in the data root
  const split = claudeCliArgs({ kind: "pdf", prompt: "p", codeRoot: "/srv/code" });
  // Then the code root is granted to the worker, after the tool flags
  assert.equal(argValue(split, "--add-dir"), "/srv/code");
  assert.ok(split.indexOf("--add-dir") > split.indexOf("--disallowedTools"));

  // And a single-root install gets the argv it always had
  const single = claudeCliArgs({ kind: "pdf", prompt: "p" });
  assert.ok(!single.includes("--add-dir"));
  assert.deepEqual(single, split.slice(0, single.length));
});

// ── --add-dir on every worker that runs in the data root (#8433) ──
//
// #8100 granted the code root to /api/run. The assistant, cv ingest, explore/ai
// and the apply planner (behind /api/apply/prefill and /api/answers) start a
// Claude worker in the same data root and build their own argv, so each is
// driven here through its real request handler. Only the CLI lookup and the
// spawn are stubbed (as in assistant-route-kimi.test.mjs), and the stub records
// the argv that would have shipped. The apply session and the tailored-CV
// lookup are stubbed too: prefill needs a live browser session for either.

test("codeRootAddDir: the code root only when it is not the data root", () => {
  // Given a split-root install
  // Then the code root itself is returned, not a resolved or parent form of it
  assert.equal(codeRootAddDir("/srv/career ops/code", "/srv/career ops/data"), "/srv/career ops/code");

  // And a single-root install, however its two paths are spelled, gets none
  assert.equal(codeRootAddDir("/srv/co", "/srv/co"), undefined);
  assert.equal(codeRootAddDir("/srv/co/", "/srv/co"), undefined);
  assert.equal(codeRootAddDir("/srv/co/web/..", "/srv/co"), undefined);
  assert.equal(codeRootAddDir("", "/srv/co"), undefined);
});

test("addDirArgs: one --add-dir pair, or nothing", () => {
  // A path with spaces is ONE argv element: no shell parses this array, so it
  // needs no quoting, and quoting it would make the quotes part of the path
  assert.deepEqual(addDirArgs("/srv/career ops/code"), ["--add-dir", "/srv/career ops/code"]);
  assert.deepEqual(addDirArgs(undefined), []);
  assert.deepEqual(addDirArgs(""), []);
  // claudeCliArgs (/api/run, #8100) now spells its tail through the same helper
  const run = claudeCliArgs({ kind: "pdf", prompt: "p", codeRoot: "/srv/career ops/code" });
  assert.deepEqual(run.slice(-2), ["--add-dir", "/srv/career ops/code"]);
});

const clisUrl = pathToFileURL(path.join(import.meta.dirname, "../../src/lib/clis.ts")).href;
const routeStubs = {
  "@/lib/clis": `import { KNOWN } from ${JSON.stringify(clisUrl)};
const found = (id) => {
  const spec = KNOWN.find((cli) => cli.id === id);
  return spec ? { spec, binPath: "/fixture/never-run", substitutedFrom: null } : null;
};
export const resolveCliOrFallback = found;
export const resolveCli = found;
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = (id) => ({ error: "Fixture CLI unavailable: " + id });`,
  // Records the argv, cwd and fencing record, then closes at once with no output.
  "@/lib/spawn-cli.mjs": `import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
export function spawnHeadlessCli(binPath, args, options, fencing) {
  globalThis.__addDirLaunches.push({ args, cwd: options.cwd, fencing });
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = null;
  child.pid = 0;
  child.kill = () => true;
  setTimeout(() => {
    child.stdout.end();
    child.stderr.end();
    setTimeout(() => child.emit("close", 0, null), 5);
  }, 5);
  return child;
}`,
  "@/lib/apply/session": `export const getSession = (id) => id === "fixture-session"
  ? { title: "Fixture form", fields: [{ id: "f1", type: "text", label: "Preferred name", required: false }] }
  : undefined;`,
  "@/lib/apply/cv": `export const resolveSessionCv = async () => null;`,
};
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify(routeStubs)};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const routes = {
  assistant: (await import("../../src/app/api/assistant/route.ts")).POST,
  ingest: (await import("../../src/app/api/cv/ingest/route.ts")).POST,
  explore: (await import("../../src/app/api/explore/ai/route.ts")).POST,
  prefill: (await import("../../src/app/api/apply/prefill/route.ts")).POST,
  answers: (await import("../../src/app/api/answers/route.ts")).POST,
};
const { runPlanner } = await import("../../src/lib/apply/planner.ts");

const post = (route, url, body) => route(new Request(`http://fixture.invalid${url}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));

/**
 * Each entry point, driven to its spawn. `capabilities` is the record the route
 * declares, so the captured argv can be put back through the real fencing check.
 */
const ENTRY_POINTS = [
  {
    name: "/api/assistant",
    capabilities: CAPS.networkReadOnly,
    call: (cliId) => post(routes.assistant, "/api/assistant", { message: "What should I apply to?", cliId, history: [] }),
  },
  {
    name: "/api/cv/ingest",
    capabilities: CAPS.localReadOnly,
    call: (cliId) => post(routes.ingest, "/api/cv/ingest", { text: "# CV -- Fictional Candidate\\nBuilt reliable software.", cliId }),
  },
  {
    name: "/api/explore/ai",
    capabilities: CAPS.webSearchOnly,
    call: (cliId) => post(routes.explore, "/api/explore/ai", { query: "platform engineering roles", cliId }),
  },
  {
    name: "/api/apply/prefill (runPlanner)",
    capabilities: CAPS.localReadOnly,
    planner: true,
    call: (cliId) => post(routes.prefill, "/api/apply/prefill", { sessionId: "fixture-session", cliId }),
  },
  {
    name: "/api/answers (runPlanner)",
    capabilities: CAPS.localReadOnly,
    planner: true,
    call: (cliId) => post(routes.answers, "/api/answers", { n: "1", questions: [{ question: "Why this team?", answer: "" }], draft: true, cliId }),
  },
];

/**
 * Point the routes at fixture roots for one test. Both directory names hold a
 * space, so every case below also covers a path with spaces. `split: false` is a
 * single-root install: one directory is both the code root and the data root.
 */
function useRoots(t, { split }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "co-add-dir-"));
  const code = path.join(base, split ? "code root" : "single root");
  const data = split ? path.join(base, "data root") : code;
  for (const dir of new Set([code, data])) fs.mkdirSync(dir, { recursive: true });
  // The mode files the routes read from the code root, as fixtures
  fs.mkdirSync(path.join(code, "modes"), { recursive: true });
  fs.writeFileSync(path.join(code, "modes", "discover.md"), "# Discover (fixture)\\n");
  fs.writeFileSync(path.join(code, "modes", "cv-ingest.md"), "# CV ingest (fixture)\\n");
  // A report for /api/answers to draft against, in the data root
  fs.mkdirSync(path.join(data, "reports"), { recursive: true });
  fs.writeFileSync(path.join(data, "reports", "001-fixture-co-2026-01-01.md"), "# Fixture Co -- Engineer\\n\\n**Score:** 4.2/5\\n");
  const keys = ["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_PROFILE", "CAREER_OPS_TRACKER"];
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CAREER_OPS_ROOT = data;
  process.env.CAREER_OPS_CODE_ROOT = code;
  globalThis.__addDirLaunches = [];
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete globalThis.__addDirLaunches;
    fs.rmSync(base, { recursive: true, force: true });
  };
  t.after(cleanup);
  return { code, data, cleanup };
}

/** Drive one entry point to its spawn and return the one launch it made. */
async function launch(entry, cliId) {
  const response = await entry.call(cliId);
  await response.text(); // a streaming route reaches its spawn inside the stream
  const launches = globalThis.__addDirLaunches;
  assert.equal(launches.length, 1, `${entry.name} should start exactly one worker (status ${response.status})`);
  return launches[0];
}

const addDirCount = (args) => args.filter((a) => a === "--add-dir").length;

for (const entry of ENTRY_POINTS) {
  test(`${entry.name}: a split-root install grants Claude the code root, last and once`, async (t) => {
    // Given a data root and a separate code root, both with spaces in their paths
    const { code, data } = useRoots(t, { split: true });

    // When the entry point starts its Claude worker
    const { args, cwd, fencing } = await launch(entry, "claude");

    // Then the worker still runs in the data root...
    assert.equal(cwd, data);
    // ...and is granted exactly the code root, as one argv element, after its
    // tool flags, with no second --add-dir anywhere
    assert.equal(addDirCount(args), 1);
    assert.deepEqual(args.slice(-2), ["--add-dir", code]);
    assert.ok(args.indexOf("--add-dir") > args.indexOf("--disallowedTools"));

    // And the grant changed no permission: the same read-only scope, every
    // write tool still denied by name (so --add-dir adds reads, not edits under
    // acceptEdits), MCP still locked, and the real fencing check still certifies it
    assert.equal(grantsWriteCapability({ allowed: argValue(args, "--allowedTools"), disallowed: "" }), false);
    const denied = toolNames(argValue(args, "--disallowedTools"));
    for (const tool of WRITE_CAPABLE_TOOLS) assert.ok(denied.includes(tool), `${entry.name} must still deny ${tool}`);
    // The granted checkout is where the API keys live, so its secret files are
    // denied with the grant, on every route and not only the planner's
    const { deny: secretDeny } = plannerSecretDeny(code);
    assert.ok(secretDeny.includes("Read(//"), "the fixture code root must be one the deny can name");
    assert.ok(argValue(args, "--disallowedTools").endsWith(`,${secretDeny}`), `${entry.name} must deny the code root's .env files`);
    assert.ok(args.includes("--strict-mcp-config"));
    assert.equal(fencing.capabilities, entry.capabilities);
    assert.deepEqual(fenceArgs({ cliId: "claude", args, capabilities: entry.capabilities }).args, args);
  });

  test(`${entry.name}: a single-root install keeps the argv it had before #8433`, async (t) => {
    // Given one directory that is both the code root and the data root
    // (first the same request on a split root, to compare against)
    const splitRoots = useRoots(t, { split: true });
    const split = (await launch(entry, "claude")).args;
    splitRoots.cleanup();
    useRoots(t, { split: false });

    // When the same request starts its Claude worker
    const { args } = await launch(entry, "claude");

    // Then no directory is added...
    assert.equal(addDirCount(args), 0);
    // ...and apart from the --add-dir tail, the argv is the split one, flag for
    // flag: the grant is the only difference between the two installs. The deny
    // list also names the code root's secrets on a split root, so that one
    // value is compared separately below.
    const same = (a) => a.map((v, i) => (a[i - 1] === "--disallowedTools" || a[i - 1] === "-p" ? "<value>" : v));
    assert.deepEqual(same(args), same(split.slice(0, -2)));
    const deny = argValue(args, "--disallowedTools");
    if (entry.planner) {
      assert.ok(deny.endsWith(`,${SECRET_READ_DENY}`), "a single-root planner keeps the cwd-relative secret deny alone");
      assert.ok(!deny.includes("Read(//"), "and names no absolute path");
    } else {
      assert.ok(!deny.includes("Read("), "a single-root route names no secret rule, as before");
      assert.ok(argValue(split, "--disallowedTools").startsWith(`${deny},Read(`), "the split root only adds to it");
    }
  });

  test(`${entry.name}: another CLI gets no --add-dir on a split root`, async (t) => {
    // Given a split-root install and a runtime whose argv comes from its spec
    useRoots(t, { split: true });

    // When the entry point starts it
    const { args } = await launch(entry, "gemini");

    // Then nothing here adds a directory to its command line: Claude-only
    assert.equal(addDirCount(args), 0);
    assert.equal(args[0], "-p");
  });
}

test("runPlanner: the planner's .env deny covers the directory it is granted", async (t) => {
  // Given a split-root planner run. SECRET_READ_DENY is relative to the cwd, and
  // Claude Code documents such a rule as covering the cwd only, so the code root
  // the planner is now granted needs the same patterns as absolute rules.
  // The code root is a POSIX path because this case forces platform "linux": a
  // native Windows fixture path (C:\...) would be refused under path.posix and
  // fail the case there. The spawn is stubbed, so the directory need not exist;
  // the route tests above cover native fixture paths on every OS.
  const { data } = useRoots(t, { split: true });
  const code = "/srv/career ops/code";
  const run = await runPlanner({
    cliId: "claude",
    spec: { id: "claude", name: "Claude Code", args: (p) => ["-p", p] },
    binPath: "/fixture/never-run",
    prompt: "PROMPT",
    fieldCount: 1,
    cwd: data,
    addDir: code,
    t0: Date.now(),
    log: () => {},
    platform: "linux",
  });
  assert.equal(run.refused, undefined);
  const { args } = globalThis.__addDirLaunches[0];
  const deny = argValue(args, "--disallowedTools");
  // Then the cwd rules stay, and the code root's .env files are denied by absolute path
  assert.ok(deny.includes(SECRET_READ_DENY));
  for (const glob of ["**/.env", "**/.env.*", "**/*.env"]) {
    assert.ok(deny.includes(`Read(/${code}/${glob})`), `deny must name ${glob} under the code root: ${deny}`);
  }
  assert.deepEqual(args.slice(-2), ["--add-dir", code]);
});

test("plannerSecretDeny: absolute rules for a granted dir; none when there is none", () => {
  assert.deepEqual(plannerSecretDeny(undefined, "linux"), { deny: SECRET_READ_DENY });
  // A path with spaces is written as spelled (Claude's own docs show a spaced path in a rule)
  assert.deepEqual(plannerSecretDeny("/srv/career ops/code/", "linux"), {
    deny: `${SECRET_READ_DENY},Read(//srv/career ops/code/**/.env),Read(//srv/career ops/code/**/.env.*),Read(//srv/career ops/code/**/*.env)`,
    addDir: "/srv/career ops/code/",
  });
  // Windows: Claude matches against the POSIX form it normalizes C:\ to
  assert.equal(
    plannerSecretDeny("C:\\career ops\\code", "win32").deny.split(",").at(-3),
    "Read(//c/career ops/code/**/.env)",
  );
});

test("plannerSecretDeny: a dir its deny cannot name literally is not granted", () => {
  // A comma splits the comma-joined deny list; glob characters and ! change what
  // the pattern matches; a UNC path has no drive form. Each is refused rather
  // than granted with a deny that does not cover it.
  for (const [dir, platform] of [
    ["/srv/co,old/code", "linux"],
    ["/srv/co*/code", "linux"],
    ["/srv/co[1]/code", "linux"],
    ["/srv/{co}/code", "linux"],
    ["/srv/!co/code", "linux"],
    ["\\\\server\\share\\career-ops", "win32"],
  ]) {
    assert.deepEqual(plannerSecretDeny(dir, platform), { deny: SECRET_READ_DENY }, dir);
  }
});

test("grantWithSecretDeny: the grant and its secret deny travel together", () => {
  const scope = { allowed: "Read", disallowed: "Write,Task" };
  const log = (m) => lines.push(m);
  const lines = [];
  // No directory: the scope as it was
  assert.deepEqual(grantWithSecretDeny(scope, undefined, { platform: "linux", log }), scope);
  // A directory the deny can name: granted, with the planner's rules appended
  assert.deepEqual(grantWithSecretDeny(scope, "/srv/career ops/code", { platform: "linux", log }), {
    allowed: "Read",
    disallowed: `Write,Task,${plannerSecretDeny("/srv/career ops/code", "linux").deny}`,
    addDir: "/srv/career ops/code",
  });
  assert.deepEqual(lines, []);
  // A directory it cannot name: not granted, and the log says why
  const refused = grantWithSecretDeny(scope, "/srv/co,old/code", { platform: "linux", log });
  assert.equal(refused.addDir, undefined);
  assert.equal(refused.disallowed, `Write,Task,${SECRET_READ_DENY}`);
  assert.ok(lines.some((m) => m.includes("Code root not granted to the worker")), lines.join("\n"));
});

test("runPlanner: an ungrantable code root leaves the single-root argv and says why", async (t) => {
  const { data } = useRoots(t, { split: true });
  const lines = [];
  await runPlanner({
    cliId: "claude",
    spec: { id: "claude", name: "Claude Code", args: (p) => ["-p", p] },
    binPath: "/fixture/never-run",
    prompt: "PROMPT",
    fieldCount: 1,
    cwd: data,
    addDir: "/srv/co,old/code",
    t0: Date.now(),
    log: (m) => lines.push(m),
    platform: "linux",
  });
  const { args } = globalThis.__addDirLaunches[0];
  assert.equal(addDirCount(args), 0);
  assert.ok(argValue(args, "--disallowedTools").endsWith(`,${SECRET_READ_DENY}`));
  assert.ok(lines.some((m) => m.includes("Code root not granted to the planner")), lines.join("\\n"));
});
