#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getCareerOpsRoot } from "../path-resolver.mjs";
import { isWildcardAddress, planNextRun } from "../web/src/lib/bind-host.mjs";
import { isLoopbackHost } from "../web/src/lib/origin-guard.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const webDir = path.join(rootDir, "web");

// Port and host validation helpers
function parsePort(val) {
  if (!/^\d+$/.test(val)) return null;
  const p = Number(val);
  if (p < 1 || p > 65535) return null;
  return p;
}

const HOST_PATTERN = /^(localhost|[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*)$/;

function isValidHost(val) {
  if (typeof val !== "string" || val.length === 0 || val.length > 255) return false;
  if (val.includes("%")) return false;
  if (/^\d+(\.\d+)*$/.test(val)) return net.isIPv4(val);
  if (val.startsWith("[") && val.endsWith("]")) {
    return net.isIPv6(val.slice(1, -1));
  }
  if (val.includes(":")) return net.isIPv6(val);
  return HOST_PATTERN.test(val);
}

function checkPortAvailable(testPort, testHost) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (err) => {
      resolve(err.code !== "EADDRINUSE");
    });
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(testPort, testHost === "0.0.0.0" ? undefined : testHost);
  });
}

function normalizeCliHost(val) {
  const unbracketed = val.startsWith("[") && val.endsWith("]") ? val.slice(1, -1) : val;
  if (!net.isIPv6(unbracketed)) return unbracketed;
  try {
    const parsed = new URL(`http://[${unbracketed}]`).hostname;
    return parsed.startsWith("[") && parsed.endsWith("]") ? parsed.slice(1, -1) : parsed;
  } catch {
    return unbracketed;
  }
}

// Parse command-line flags
const args = process.argv.slice(2);
let port = 3000;
let host = "127.0.0.1";
let autoOpen = true;
let helpRequested = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--port") {
    if (i + 1 >= args.length || args[i + 1].startsWith("-")) {
      console.error("\x1b[31mError:\x1b[0m --port requires an integer value between 1 and 65535.");
      process.exit(1);
    }
    const parsed = parsePort(args[++i]);
    if (parsed === null) {
      console.error("\x1b[31mError:\x1b[0m Invalid --port value. Port must be an integer between 1 and 65535.");
      process.exit(1);
    }
    port = parsed;
  } else if (arg.startsWith("--port=")) {
    const parsed = parsePort(arg.slice(7));
    if (parsed === null) {
      console.error("\x1b[31mError:\x1b[0m Invalid --port value. Port must be an integer between 1 and 65535.");
      process.exit(1);
    }
    port = parsed;
  } else if (arg === "--host") {
    if (i + 1 >= args.length || args[i + 1].startsWith("-")) {
      console.error("\x1b[31mError:\x1b[0m --host requires a hostname or IP address.");
      process.exit(1);
    }
    const val = args[++i];
    if (!isValidHost(val)) {
      console.error(`\x1b[31mError:\x1b[0m Invalid --host value: "${val}". Must be a valid hostname or IP address.`);
      process.exit(1);
    }
    host = normalizeCliHost(val);
  } else if (arg.startsWith("--host=")) {
    const val = arg.slice(7);
    if (!isValidHost(val)) {
      console.error(`\x1b[31mError:\x1b[0m Invalid --host value: "${val}". Must be a valid hostname or IP address.`);
      process.exit(1);
    }
    host = normalizeCliHost(val);
  } else if (arg === "--no-open" || arg === "--noopen") {
    autoOpen = false;
  } else if (arg === "--help" || arg === "-h") {
    helpRequested = true;
  } else {
    console.error(`\x1b[31mError:\x1b[0m Unknown argument: "${arg}". Run with --help for usage.`);
    process.exit(1);
  }
}

if (helpRequested) {
  console.log("Usage: npm run ui [options]");
  console.log("Options:");
  console.log("  --port=<num>    Port to listen on (default: 3000)");
  console.log("  --host=<addr>   Host interface to bind to (default: 127.0.0.1)");
  console.log("  --no-open       Do not open the browser automatically");
  process.exit(0);
}

// The web app runs the checkout's own scripts, which need the root packages.
// Without them the server starts and routes such as /api/templates answer 500.
// Both installs are checked before exiting, so one run names every command.
const installCommands = [];

const { dependencies } = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf-8"));
const missingPackages = Object.keys(dependencies).filter((name) => {
  try {
    import.meta.resolve(name);
    return false;
  } catch (err) {
    return err.code === "ERR_MODULE_NOT_FOUND";
  }
});
if (missingPackages.length > 0) {
  console.error(`\x1b[31mError:\x1b[0m career-ops dependencies are not installed (missing: ${missingPackages.join(", ")}).`);
  installCommands.push("npm install");
}

try {
  createRequire(path.join(webDir, "package.json")).resolve("next/package.json");
} catch (err) {
  if (err.code !== "MODULE_NOT_FOUND") throw err;
  console.error("\x1b[31mError:\x1b[0m Web UI dependencies are not installed (next was not found from web/).");
  installCommands.push("npm --prefix web ci");
}

if (installCommands.length > 0) {
  console.error(`Install them once, then retry:\n  ${installCommands.join("\n  ")}\n`);
  process.exit(1);
}

// Print header banner
console.log("\x1b[1m\x1b[36m=====================================================\x1b[0m");
console.log("\x1b[1m\x1b[36m             Career-ops Local Web UI                \x1b[0m");
console.log("\x1b[1m\x1b[36m=====================================================\x1b[0m\n");

// Resolve data root canonically
const dataRoot = getCareerOpsRoot();
console.log("\x1b[32m✓\x1b[0m Data root resolved: " + dataRoot);

// Plan Next.js run and resolve bind host from CAREER_OPS_WEB_ALLOWED_HOSTS
const plan = planNextRun({
  command: "dev",
  extra: host !== "127.0.0.1" ? ["-H", host, "-p", String(port)] : ["-p", String(port)],
  envValue: process.env.CAREER_OPS_WEB_ALLOWED_HOSTS,
});
if (!plan.ok) {
  console.error(`\x1b[31mError:\x1b[0m ${plan.error}`);
  process.exit(1);
}
if (!isLoopbackHost(host) && plan.grantsNoNewHost) {
  console.error(`\x1b[31mError:\x1b[0m --host cannot open the UI to the network without CAREER_OPS_WEB_ALLOWED_HOSTS opt-in.`);
  console.error(`To allow network access, set CAREER_OPS_WEB_ALLOWED_HOSTS="${host}". See web/README.md.\n`);
  process.exit(1);
}

const bindHost = plan.hostFlagSupplied ? host : plan.bindHost;

// Verify target port is not already occupied by an unrelated service
const isAvailable = await checkPortAvailable(port, bindHost);
if (!isAvailable) {
  console.error(`\x1b[31mError:\x1b[0m Port ${port} is already in use by another process.`);
  console.error(`Please specify an alternate port using --port=<number>.\n`);
  process.exit(1);
}

// Bracketed host for HTTP URL if IPv6 literal; use localhost for wildcard addresses
const rawUrlHost = isWildcardAddress(bindHost) ? "localhost" : bindHost;
const urlHost = rawUrlHost.includes(":") && !rawUrlHost.startsWith("[") ? `[${rawUrlHost}]` : rawUrlHost;

const url = `http://${urlHost}:${port}`;

console.log("\n\x1b[1mStarting Career-ops Web Server...\x1b[0m");
console.log(`\x1b[32mWeb UI:\x1b[0m \x1b[4m\x1b[34m${url}\x1b[0m\n`);
console.log("Press \x1b[1mCtrl+C\x1b[0m to stop.\n");

// Function to open browser
function openBrowser(targetUrl) {
  if (!autoOpen) return;
  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") return;
  const safeHref = parsedUrl.href;
  const platform = process.platform;
  let cmd, cmdArgs;
  if (platform === "win32") {
    cmd = "cmd.exe";
    cmdArgs = ["/c", "start", "", safeHref];
  } else if (platform === "darwin") {
    cmd = "open";
    cmdArgs = [safeHref];
  } else {
    cmd = "xdg-open";
    cmdArgs = [safeHref];
  }
  try {
    spawn(cmd, cmdArgs, { detached: true, stdio: "ignore" }).unref();
  } catch {
    // Ignore browser open errors
  }
}

// Check if next is ready before opening
let opened = false;
let polling = autoOpen;
let pollTimer = null;
function schedulePoll(delayMs) {
  if (!polling || opened) return;
  pollTimer = setTimeout(pollReady, delayMs);
}
function clearPollTimer() {
  polling = false;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}
function pollReady() {
  pollTimer = null;
  if (opened || !polling) return;
  let retryScheduled = false;
  const scheduleRetry = () => {
    if (retryScheduled || opened || !polling) return;
    retryScheduled = true;
    schedulePoll(500);
  };
  const req = http.get(url, (res) => {
    res.resume();
    if (res.statusCode && res.statusCode < 500 && !opened && polling) {
      opened = true;
      clearPollTimer();
      openBrowser(url);
    } else {
      scheduleRetry();
    }
  });
  req.setTimeout(2000, () => {
    req.destroy();
  });
  req.on("error", () => {
    scheduleRetry();
  });
}

// Environment for the web server
const childEnv = {
  ...process.env,
  PORT: String(port),
  HOSTNAME: bindHost,
  CAREER_OPS_ROOT: dataRoot,
};

// Resolve a relative CAREER_OPS_PORTALS against the directory the launcher runs
// from, as the installers do. The server starts with cwd web/, so without this
// `npm run ui` from the repo root would read web/config/portals.yml while the
// installed scheduled task reads <root>/config/portals.yml. A whitespace-only
// value reads as unset, matching portalsConfigPath().
const portalsOverride = process.env.CAREER_OPS_PORTALS?.trim();
if (portalsOverride) {
  childEnv.CAREER_OPS_PORTALS = path.resolve(process.cwd(), portalsOverride);
} else {
  delete childEnv.CAREER_OPS_PORTALS;
}

// Spawn Next.js server directly via node executable (no shell parsing, avoiding shell escaping issues)
const isWindows = process.platform === "win32";
const serverScript = path.join(webDir, "server.mjs");
const serverArgs = [serverScript, "dev", "-p", String(port)];
if (bindHost !== "127.0.0.1") {
  serverArgs.push("-H", bindHost);
}

const child = spawn(process.execPath, serverArgs, {
  cwd: webDir,
  env: childEnv,
  stdio: "inherit",
  shell: false,
});

if (autoOpen) schedulePoll(1000);

// Graceful exit
let shuttingDown = false;
function cleanup() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearPollTimer();
  console.log("\nShutting down Career-ops UI...");
  if (child && !child.killed && child.exitCode === null) {
    if (isWindows) {
      try {
        spawnSync("taskkill", ["/pid", child.pid.toString(), "/f", "/t"], { stdio: "ignore" });
      } catch {}
    } else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  } else {
    process.exit(0);
  }
}

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
child.on("exit", (code, signal) => {
  clearPollTimer();
  if (!opened && code !== 0) {
    console.error(`\x1b[31mError:\x1b[0m Web server exited ${code === null ? `on ${signal}` : `with code ${code}`} before it was ready. The output above says why.`);
  }
  process.exit(code || 0);
});
