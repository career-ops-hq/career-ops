// `npm run ui` from the repo root must hand the web server the same absolute
// CAREER_OPS_PORTALS the installers write into the scheduled task: a relative
// override resolves against the directory the launcher is run from, not web/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const COPIED = [
  "scripts/ui-server.mjs",
  "path-resolver.mjs",
  "web/src/lib/bind-host.mjs",
  "web/src/lib/origin-guard.mjs",
];

function launcherTree() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "co-ui-server-portals-")));
  for (const rel of COPIED) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    cpSync(join(ROOT, rel), join(dir, rel));
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "career-ops", dependencies: {} }));
  writeFileSync(join(dir, "web", "package.json"), JSON.stringify({ name: "web", dependencies: { next: "^15.0.0" } }));
  const nextDir = join(dir, "web", "node_modules", "next");
  mkdirSync(nextDir, { recursive: true });
  writeFileSync(join(nextDir, "package.json"), JSON.stringify({ name: "next", version: "1.0.0", main: "index.js" }));
  writeFileSync(join(nextDir, "index.js"), "");
  writeFileSync(join(dir, 'web', 'server.mjs'), 'process.stdout.write("CHILD=" + JSON.stringify({ portals: process.env.CAREER_OPS_PORTALS ?? null, cwd: process.cwd() })); process.exit(0);');
  return dir;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function launch(dir, extraEnv = {}) {
  const port = await freePort();
  const run = spawnSync(process.execPath, [join(dir, "scripts", "ui-server.mjs"), "--no-open", "--port=" + port], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_WEB_ALLOWED_HOSTS: "",
      ...extraEnv,
    },
  });
  const out = run.stdout || "";
  const at = out.lastIndexOf("CHILD=");
  return { ...run, child: at >= 0 ? JSON.parse(out.slice(at + 6).trim()) : null };
}

test("a relative CAREER_OPS_PORTALS resolves against the launcher directory", async () => {
  const dir = launcherTree();
  try {
    const run = await launch(dir, { CAREER_OPS_PORTALS: "config/portals.yml" });
    assert.equal(run.status, 0, (run.stdout || "") + (run.stderr || ""));
    assert.equal(run.child.portals, join(dir, "config", "portals.yml"));
    assert.equal(run.child.cwd, join(dir, "web"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an absolute CAREER_OPS_PORTALS is passed through unchanged", async () => {
  const dir = launcherTree();
  try {
    const abs = join(dir, "elsewhere", "portals.yml");
    const run = await launch(dir, { CAREER_OPS_PORTALS: abs });
    assert.equal(run.status, 0, (run.stdout || "") + (run.stderr || ""));
    assert.equal(run.child.portals, abs);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("surrounding whitespace around CAREER_OPS_PORTALS is trimmed before resolving", async () => {
  const dir = launcherTree();
  try {
    const run = await launch(dir, { CAREER_OPS_PORTALS: "  config/portals.yml  " });
    assert.equal(run.status, 0, (run.stdout || "") + (run.stderr || ""));
    assert.equal(run.child.portals, join(dir, "config", "portals.yml"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a whitespace-only CAREER_OPS_PORTALS is treated as unset", async () => {
  const dir = launcherTree();
  try {
    const run = await launch(dir, { CAREER_OPS_PORTALS: "   " });
    assert.equal(run.status, 0, (run.stdout || "") + (run.stderr || ""));
    assert.equal(run.child.portals, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
