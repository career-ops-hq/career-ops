// The argv each web worker gets from core/headless-launch.mjs (#9220).
//
// The web used to build each CLI's headless argv in clis.ts, run-cli-support,
// cli-fencing and six call sites that spelled Claude's inline. They now take it
// from the module, and fencing (cli-fencing.mjs, claudeScopeFlags) adds the
// permission flags. This suite pins the argv the web launched before the move,
// so a change to the module that alters a web worker's flags is a red test.
// The #2876 rule in modes/_headless.md holds: no web worker carries a blanket
// auto-approve flag, and the web launches none of the core kinds that do.
//
// Run: node --experimental-strip-types --test tests/lib/headless-launch-web.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listTree } from "../../../lib/walk-tree.mjs";
import { cliBin, cliSubcommand, EXPLORE_CODEX_EXEC_FLAGS, headlessCommand, HeadlessLaunchError, WORKERS } from "../../src/lib/core/headless-launch.mjs";

const P = "PROMPT";
const run = (worker, cli, extra = {}) => headlessCommand({ worker, cli, prompt: P, ...extra });

const TEXT = {
  claude: ["-p", P],
  codex: ["exec", P],
  gemini: ["-p", P],
  kimi: ["-p", P],
  opencode: ["run", P],
  pi: ["--no-session", "-p", P],
  copilot: ["-p", P],
  qwen: ["-p", P],
  antigravity: ["-p", P],
  grok: ["-p", P],
  hermes: ["chat", "-q", P, "--oneshot", "-Q", "--no-restore-cwd"],
  omp: ["-p", P],
};
const CLAUDE_STREAM = ["-p", P, "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
const STREAM = {
  claude: CLAUDE_STREAM,
  codex: ["exec", "--json", "--color", "never", P],
  kimi: ["--output-format", "stream-json", "-p", P],
  grok: ["-p", P, "--output-format", "streaming-json"],
};
const CHAT = { ...TEXT, claude: CLAUDE_STREAM };
const EXPLORE = {
  ...CHAT,
  codex: ["exec", "--strict-config", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--output-last-message", "/tmp/answer.txt", P],
};

const PINNED = { text: TEXT, stream: STREAM, chat: CHAT, explore: EXPLORE };

for (const [worker, table] of Object.entries(PINNED)) {
  test(`the ${worker} worker launches each CLI with the argv the web shipped before #9220`, () => {
    assert.deepEqual(Object.keys(WORKERS[worker]).sort(), Object.keys(table).sort());
    for (const [cli, args] of Object.entries(table)) {
      const launch = run(worker, cli, { outputFile: "/tmp/answer.txt" });
      assert.deepEqual(launch, { bin: cliBin(cli), args }, `${worker} / ${cli}`);
    }
  });
}

test("antigravity launches as agy", () => {
  assert.equal(run("text", "antigravity").bin, "agy");
});

test("the drive worker resumes its Claude session when it has one", () => {
  assert.deepEqual(run("drive", "claude").args, ["-p", P, "--output-format", "json"]);
  assert.deepEqual(run("drive", "claude", { resumeId: "s-1" }).args, ["-p", "--resume", "s-1", P, "--output-format", "json"]);
  assert.throws(() => run("drive", "codex"), HeadlessLaunchError);
});

test("the usage worker reads plan usage with user settings and no hooks", () => {
  assert.deepEqual(headlessCommand({ worker: "usage", cli: "claude", prompt: "/usage" }).args, [
    "-p", "/usage", "--output-format", "json", "--setting-sources", "user", "--settings", '{"disableAllHooks":true}',
  ]);
});

test("explore under codex refuses to launch without an answer file", () => {
  assert.throws(() => run("explore", "codex"), HeadlessLaunchError);
});

test("the explore probe list is every flag the explore launch passes after exec", () => {
  const args = run("explore", "codex", { outputFile: "/tmp/answer.txt" }).args;
  assert.deepEqual(args.filter((a) => a.startsWith("--")), [...EXPLORE_CODEX_EXEC_FLAGS]);
});

test("codex fencing anchors on the subcommand every codex launch uses", () => {
  assert.equal(cliSubcommand("codex"), "exec");
  assert.equal(cliSubcommand("claude"), undefined);
  for (const worker of Object.keys(PINNED)) {
    const args = run(worker, "codex", { outputFile: "/tmp/answer.txt" }).args;
    assert.equal(args[0], cliSubcommand("codex"), worker);
  }
});

const AUTO_APPROVE = [
  "--always-approve", "--dangerously-skip-permissions", "--dangerously-bypass-approvals-and-sandbox",
  "--yolo", "--full-auto", "--auto-approve", "--approve-all", "--skip-permissions", "--no-confirm",
];
const WEB_WORKERS = ["text", "stream", "chat", "explore", "drive", "usage"];

test("no web worker carries a blanket auto-approve flag (#2876)", () => {
  for (const worker of WEB_WORKERS) {
    for (const cli of Object.keys(WORKERS[worker])) {
      const { args } = run(worker, cli, { outputFile: "/tmp/answer.txt" });
      assert.deepEqual(args.filter((a) => AUTO_APPROVE.includes(a)), [], `${worker} / ${cli}`);
    }
  }
});

test("the web launches only its own worker kinds", () => {
  // The copied table also holds batch and tailor, which carry the #2876 grants.
  // A web file that named one would inherit them.
  const src = fileURLToPath(new URL("../../src", import.meta.url));
  const named = new Set();
  for (const file of listTree(src, { match: /\.(mjs|ts|tsx)$/ })) {
    if (file === path.join(src, "lib", "core", "headless-launch.mjs")) continue;
    for (const m of readFileSync(file, "utf8").matchAll(/headlessCommand\(\{\s*worker:\s*"([^"]+)"/g)) named.add(m[1]);
  }
  assert.ok(named.size >= 4, `found only ${[...named].join(", ")}: has the call shape changed?`);
  assert.deepEqual([...named].filter((w) => !WEB_WORKERS.includes(w)), []);
});

test("no client component imports the launch module", () => {
  // The module imports node:fs, node:path and node:url, which a browser bundle
  // cannot hold, and the root layout renders client components on every route.
  // Follows static imports (relative and "@/") from every "use client" file.
  const src = fileURLToPath(new URL("../../src", import.meta.url));
  const target = path.join(src, "lib", "core", "headless-launch.mjs");
  const files = listTree(src, { match: /\.(mjs|ts|tsx)$/ });
  const resolveImport = (from, spec) => {
    const base = spec.startsWith("@/") ? path.join(src, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
    if (!base) return null;
    return ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"].map((ext) => base + ext).find((p) => files.includes(p)) ?? null;
  };
  const importsOf = new Map(files.map((file) => [file, [...readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm)]
    .map((m) => resolveImport(file, m[1] ?? m[2])).filter(Boolean)]));
  const clients = files.filter((file) => /^\s*["']use client["']/.test(readFileSync(file, "utf8")));
  assert.ok(clients.length >= 10, `found only ${clients.length} client modules: has the directive check stopped matching?`);
  const reaching = clients.filter((start) => {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const file = queue.shift();
      if (file === target) return true;
      for (const next of importsOf.get(file) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
    return false;
  });
  assert.deepEqual(reaching.map((f) => path.relative(src, f)), []);
});
