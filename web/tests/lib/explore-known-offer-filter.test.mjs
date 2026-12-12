// /api/explore/ai drops offers the user already has before they leave the
// server (makeKnownOfferFilter), instead of sending every URL in scan history
// to the browser for the client parser to check.
//
// Run:  node --test tests/lib/explore-known-offer-filter.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeKnownOfferFilter, makeAiStreamParser, canon } from "../../src/lib/explore-ai.ts";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REMOVED_KNOWN_ROUTE = "src/app/api/explore/ai/known/route.ts";
const CHECKOUT_MARKERS = ["package.json", "src/app/api/explore/ai/route.ts"];
const REPO_LOCATION_ENV = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_WORK_TREE",
]);

function cleanGitEnv(extra = {}) {
  const env = { ...process.env, ...extra, LC_ALL: "C", LANGUAGE: "C" };
  for (const key of Object.keys(env)) {
    if (REPO_LOCATION_ENV.has(key.toUpperCase())) delete env[key];
  }
  return env;
}

/**
 * Returns true when `relPath` is tracked in git (inside a git checkout of this
 * source tree) or present on disk (outside a git checkout, e.g. a shipped
 * source archive or an archive unpacked inside an unrelated parent repository).
 * Untracked local files in a tracked checkout are ignored and left untouched.
 */
function isRouteTrackedOrShipped(rootDir, relPath, env = cleanGitEnv()) {
  const res = spawnSync("git", ["ls-files", "-z", "--", relPath, ...CHECKOUT_MARKERS], {
    cwd: rootDir,
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  if (res.error) {
    if (res.error.code === "ENOENT") {
      return existsSync(join(rootDir, relPath));
    }
    throw res.error;
  }

  if (res.status === 0) {
    const tracked = (res.stdout || "").split("\0").filter(Boolean);
    if (tracked.includes(relPath)) return true;
    // If the discovered repo tracks none of this checkout's source markers,
    // `rootDir` is an untracked copy inside an unrelated parent repository.
    if (tracked.length === 0) {
      return existsSync(join(rootDir, relPath));
    }
    return false;
  }

  const stderr = String(res.stderr ?? "");
  if (/not a git repository/i.test(stderr)) {
    return existsSync(join(rootDir, relPath));
  }

  throw new Error(`git ls-files failed (status ${res.status}): ${stderr.trim() || "unknown error"}`);
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function initTempGitRepo(dir, t) {
  const emptyConfig = join(dir, ".test-gitconfig");
  writeFileSync(emptyConfig, "");
  const env = cleanGitEnv({
    GIT_CONFIG_COUNT: "0",
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_SYSTEM: emptyConfig,
  });
  delete env.GIT_CONFIG_PARAMETERS;
  delete env.GIT_CONFIG;
  const runGit = (...args) =>
    spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  const initRes = runGit("init", "-q", ".");
  if (initRes.error?.code === "ENOENT") {
    t.skip("git executable is unavailable");
    return null;
  }
  assert.equal(initRes.error, undefined, initRes.error?.message);
  assert.equal(initRes.status, 0, `git init -q . failed: ${initRes.stderr}`);
  const git = (...args) => {
    const res = runGit(...args);
    assert.equal(res.error, undefined, res.error?.message);
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout;
  };
  git("config", "core.excludesFile", emptyConfig);
  writeFileSync(join(dir, "package.json"), "{}\n");
  git("add", "package.json");
  return { git, env };
}
const envelope = (offer) => `<<offer:${JSON.stringify(offer)}>>`;
const KNOWN = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=4471829005";
const NEW = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=9999999999";

test("a known offer is dropped and everything else passes through unchanged", () => {
  const filter = makeKnownOfferFilter(new Set([canon(KNOWN)]));
  const text = `Searching boards…\n${envelope({ url: KNOWN, company: "Acme", title: "Old" })}\nand ${envelope({ url: NEW, company: "Acme", title: "New" })} done.`;
  const out = filter.feed(text) + filter.flush();
  assert.equal(out, `Searching boards…\n\nand ${envelope({ url: NEW, company: "Acme", title: "New" })} done.`);
});

test("the key is the client parser's: a tracking param on a known URL is still known", () => {
  const filter = makeKnownOfferFilter(new Set([canon(KNOWN)]));
  const out = filter.feed(envelope({ url: `${KNOWN}&utm_source=x`, company: "Acme", title: "Old" })) + filter.flush();
  assert.equal(out, "");
});

test("envelopes and openers split across chunks are reassembled before deciding", () => {
  const filter = makeKnownOfferFilter(new Set([canon(KNOWN)]));
  const text = `a ${envelope({ url: KNOWN, title: "Old" })} b ${envelope({ url: NEW, title: "New" })} c`;
  let out = "";
  for (const ch of text) out += filter.feed(ch); // one character at a time
  out += filter.flush();
  assert.equal(out, `a  b ${envelope({ url: NEW, title: "New" })} c`);
});

test("a malformed envelope passes through for the client to report", () => {
  const filter = makeKnownOfferFilter(new Set([canon(KNOWN)]));
  const out = filter.feed("<<offer:{not json>> tail") + filter.flush();
  assert.equal(out, "<<offer:{not json>> tail");
  const chunks = makeAiStreamParser().feed(out);
  assert.equal(chunks.some((c) => c.kind === "malformed"), true);
});

test("the client parser sees exactly the new offer after the server filter", () => {
  const filter = makeKnownOfferFilter(new Set([canon(KNOWN)]));
  const parser = makeAiStreamParser();
  const chunks = parser.feed(filter.feed(envelope({ url: KNOWN, title: "Old" }) + envelope({ url: NEW, title: "New" })) + filter.flush());
  const offers = chunks.filter((c) => c.kind === "offer");
  assert.deepEqual(offers.map((c) => c.offer.url), [NEW]);
});

test("the known-URL list is no longer served to the browser", () => {
  assert.equal(isRouteTrackedOrShipped(webRoot, REMOVED_KNOWN_ROUTE), false, "GET /api/explore/ai/known still exists in tracked or shipped source");
  const provider = readFileSync(join(webRoot, "src/components/explore/explore-provider.tsx"), "utf8");
  assert.doesNotMatch(provider, /\/api\/explore\/ai\/known/);
  const route = readFileSync(join(webRoot, "src/app/api/explore/ai/route.ts"), "utf8");
  assert.match(route, /makeKnownOfferFilter\(/);
});

test("untracked local known route is ignored and left untouched in a git checkout", (t) => {
  withTempDir("co-known-untracked-", (dir) => {
    const repo = initTempGitRepo(dir, t);
    if (!repo) return;
    const localRoute = join(dir, REMOVED_KNOWN_ROUTE);
    mkdirSync(dirname(localRoute), { recursive: true });
    writeFileSync(localRoute, "// local untracked route\n");

    assert.equal(isRouteTrackedOrShipped(dir, REMOVED_KNOWN_ROUTE, repo.env), false);
    assert.equal(readFileSync(localRoute, "utf8"), "// local untracked route\n");
  });
});

test("tracked known route still fails the check in a git checkout", (t) => {
  withTempDir("co-known-tracked-", (dir) => {
    const repo = initTempGitRepo(dir, t);
    if (!repo) return;
    const trackedRoute = join(dir, REMOVED_KNOWN_ROUTE);
    mkdirSync(dirname(trackedRoute), { recursive: true });
    writeFileSync(trackedRoute, "export async function GET() {}\n");
    repo.git("add", REMOVED_KNOWN_ROUTE);

    assert.equal(isRouteTrackedOrShipped(dir, REMOVED_KNOWN_ROUTE, repo.env), true);
  });
});

test("untracked source archive inside an unrelated parent git repo falls back to disk check", (t) => {
  withTempDir("co-known-unrelated-parent-", (dir) => {
    const repo = initTempGitRepo(dir, t);
    if (!repo) return;
    const archiveWebRoot = join(dir, "untracked-archive", "web");
    mkdirSync(archiveWebRoot, { recursive: true });
    assert.equal(isRouteTrackedOrShipped(archiveWebRoot, REMOVED_KNOWN_ROUTE, repo.env), false);

    const shippedRoute = join(archiveWebRoot, REMOVED_KNOWN_ROUTE);
    mkdirSync(dirname(shippedRoute), { recursive: true });
    writeFileSync(shippedRoute, "export async function GET() {}\n");

    assert.equal(isRouteTrackedOrShipped(archiveWebRoot, REMOVED_KNOWN_ROUTE, repo.env), true);
  });
});

test("non-git shipped source falls back to checking the file on disk", () => {
  withTempDir("co-known-shipped-", (dir) => {
    const env = cleanGitEnv({ GIT_CEILING_DIRECTORIES: dirname(dir) });
    assert.equal(isRouteTrackedOrShipped(dir, REMOVED_KNOWN_ROUTE, env), false);

    const shippedRoute = join(dir, REMOVED_KNOWN_ROUTE);
    mkdirSync(dirname(shippedRoute), { recursive: true });
    writeFileSync(shippedRoute, "export async function GET() {}\n");

    assert.equal(isRouteTrackedOrShipped(dir, REMOVED_KNOWN_ROUTE, env), true);
  });
});

test("AI Explore excludes an existing job when the proposed hostname has a DNS root dot", () => {
  const saved = "https://jobs.example.com/role/123";
  const dotted = "https://jobs.example.com./role/123";
  const different = "https://jobs.example.com./role/124";

  const filter = makeKnownOfferFilter(new Set([canon(saved)]));
  const duplicateEnvelope = envelope({ url: dotted, company: "Example Co", title: "Software Engineer" });
  const differentEnvelope = envelope({ url: different, company: "Example Co", title: "Data Engineer" });
  const output = filter.feed(duplicateEnvelope + differentEnvelope) + filter.flush();

  assert.equal(output, differentEnvelope, "known job must be removed without hiding a distinct opening");
});
