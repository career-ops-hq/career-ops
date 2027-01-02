#!/usr/bin/env node
// tests/browser-suites.mjs — runs the tests/lib/*.browser.test.mjs suites, each
// against a web server of its own on disposable data (#5764).
//
// `npm test` discovers those suites too, and there they skip: each needs a
// running server's URL in an env var, and nothing set one, so they ran on no CI
// job. For every suite this creates the data root its header asks for, starts
// the BUILT app (`node server.mjs start`, so run `npm run build` first) on a free
// loopback port with CAREER_OPS_ROOT pointed at it, runs the suite with its vars
// set, and stops the server. One server per suite because several write to
// their data root, and a later suite must not see an earlier one's edits.
//
// A suite skipping here is a failure, never a pass: CAREER_OPS_REQUIRE_WEB_SERVER=1
// makes a missing var throw (tests/helpers/live-server.mjs), and the runner also
// fails on any skipped or todo test the reporter counts. A browser suite missing
// from SUITES fails the run too, so a new one cannot be left out silently.
//
// The suites launch Chrome with `channel: "chrome"` (Google Chrome, not
// Playwright's bundled Chromium); GitHub's ubuntu-latest image ships it.
//
//   node tests/browser-suites.mjs                 # every suite
//   node tests/browser-suites.mjs inbox-undo      # suites whose name contains it

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stopSharedPdfServer } from "../../lib/pdf-server.mjs";
import { REQUIRE_WEB_SERVER_ENV } from "./helpers/live-server.mjs";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIB = path.join(WEB, "tests", "lib");
const FIXTURES = path.join(WEB, "tests", "fixtures");
const READY_TIMEOUT_MS = 90_000;
const FAVICON_STUB = pathToFileURL(path.join(WEB, "tests", "helpers", "favicon-stub.mjs")).href;
const USAGE_STUB = pathToFileURL(path.join(WEB, "tests", "helpers", "usage-stub.mjs")).href;

// The suites refuse a data root outside os.tmpdir(), comparing it with the
// root's realpath. On macOS TMPDIR is a /var symlink into /private/var, so the
// children get the resolved path or every root would look like it escaped.
process.env.TMPDIR = fs.realpathSync(os.tmpdir());

// suite → its URL var, its data-root var (when it reads the root itself), and
// the fixture generator for the root. Suites whose header asks only for
// "disposable data" get blank: no tracker, and the fictional cv.md
// assistant-focus needs.
const SUITES = {
  "role-change-radar": { url: "RADAR_TEST_URL", fixture: "pipeline-status" },
  "accessible-names": { url: "ACCESSIBLE_NAMES_TEST_URL", fixture: "pipeline-status" },
  "analytics-views": { url: "ANALYTICS_TEST_URL", root: "ANALYTICS_TEST_ROOT", fixture: "pipeline-status" },
  "apply-drive-submit-block": { url: "APPLY_DRIVE_BLOCK_TEST_URL", fixture: "blank" },
  "apply-field-accessibility": { url: "APPLY_FIELDS_TEST_URL", fixture: "blank" },
  "assistant-confirmation-accessibility": { url: "ASSISTANT_CONFIRM_TEST_URL", fixture: "blank" },
  "assistant-focus": { url: "ASSISTANT_FOCUS_TEST_URL", fixture: "blank" },
  "assistant-conversation-focus": { url: "ASSISTANT_CONVERSATION_FOCUS_TEST_URL", fixture: "blank" },
  "assistant-markdown-lazy": { url: "ASSISTANT_MARKDOWN_LAZY_TEST_URL", fixture: "blank" },
  "assistant-request-feedback": { url: "ASSISTANT_FEEDBACK_TEST_URL", fixture: "blank" },
  "assistant-status-recovery": { url: "ASSISTANT_STATUS_TEST_URL", fixture: "blank" },
  "back-link-scroll": { url: "BACK_SCROLL_TEST_URL", root: "BACK_SCROLL_TEST_ROOT", fixture: "pipeline-long" },
  "chrome-overlap": { url: "CHROME_OVERLAP_TEST_URL", fixture: "pipeline-status" },
  "command-palette": { url: "COMMAND_PALETTE_TEST_URL", root: "COMMAND_PALETTE_TEST_ROOT", fixture: "pipeline-status" },
  "config-cli": { url: "CONFIG_CLI_TEST_URL", fixture: "blank" },
  "cv-editor-keep": { url: "CV_EDITOR_KEEP_TEST_URL", root: "CV_EDITOR_KEEP_TEST_ROOT", fixture: "blank" },
  "cv-preview-lines": { url: "CV_PREVIEW_LINES_TEST_URL", fixture: "blank" },
  "cv-studio-keep": { url: "CV_STUDIO_KEEP_TEST_URL", root: "CV_STUDIO_KEEP_TEST_ROOT", fixture: "cv-studio" },
  "cv-studio-preview": { url: "CV_STUDIO_PREVIEW_TEST_URL", fixture: "cv-studio-preview" },
  "cv-studio-reference": { url: "CV_STUDIO_REFERENCE_TEST_URL", root: "CV_STUDIO_REFERENCE_TEST_ROOT", fixture: "cv-studio-reference" },
  "cv-studio-restore-move": { url: "CV_STUDIO_RESTORE_TEST_URL", root: "CV_STUDIO_RESTORE_TEST_ROOT", fixture: "cv-studio-restore" },
  "cv-studio-two-tabs": { url: "CV_STUDIO_TABS_TEST_URL", root: "CV_STUDIO_TABS_TEST_ROOT", fixture: "cv-studio" },
  "cv-studio-undo": { url: "CV_STUDIO_UNDO_TEST_URL", root: "CV_STUDIO_UNDO_TEST_ROOT", fixture: "cv-studio" },
  "cv-upload": { url: "CV_UPLOAD_TEST_URL", root: "CV_UPLOAD_TEST_ROOT", fixture: "cv-upload" },
  "dialog-focus": { url: "DIALOG_FOCUS_TEST_URL", fixture: "pipeline-status" },
  "employer-preset": { url: "EXPLORE_EMPLOYER_TEST_URL", fixture: "blank" },
  "evaluation-options": { url: "EVALUATION_OPTIONS_TEST_URL", fixture: "inbox-undo" },
  "followup-dialog-error": { url: "FOLLOWUP_DIALOG_ERROR_TEST_URL", fixture: "pipeline-status" },
  "followups-loading": { url: "FOLLOWUPS_LOADING_TEST_URL", root: "FOLLOWUPS_LOADING_TEST_ROOT", fixture: "pipeline-status" },
  "follow-up-card-error": { url: "FOLLOW_UP_CARD_TEST_URL", root: "FOLLOW_UP_CARD_TEST_ROOT", fixture: "pipeline-status" },
  "inbox-pay": { url: "INBOX_PAY_TEST_URL", fixture: "inbox-pay" },
  "inbox-sort-pref": { url: "INBOX_SORT_PREF_TEST_URL", fixture: "inbox-undo" },
  "inbox-keys": { url: "INBOX_KEYS_TEST_URL", root: "INBOX_KEYS_TEST_ROOT", fixture: "inbox-undo" },
  "inbox-undo": { url: "INBOX_UNDO_TEST_URL", root: "INBOX_UNDO_TEST_ROOT", fixture: "inbox-undo" },
  "loading-transition": { url: "LOADING_TRANSITION_TEST_URL", root: "LOADING_TRANSITION_TEST_ROOT", fixture: "pipeline-status" },
  "match-notes": { url: "MATCH_NOTES_TEST_URL", root: "MATCH_NOTES_TEST_ROOT", fixture: "match-notes" },
  "mobile-nav-drawer": { url: "MOBILE_NAV_TEST_URL", fixture: "blank" },
  "page-swap": { url: "PAGE_SWAP_TEST_URL", fixture: "pipeline-status" },
  "palette-escape": { url: "PALETTE_ESCAPE_TEST_URL", fixture: "pipeline-status" },
  "paste-job": { url: "PASTE_JOB_TEST_URL", root: "PASTE_JOB_TEST_ROOT", fixture: "inbox-undo" },
  "pipeline-board": { url: "PIPELINE_BOARD_TEST_URL", root: "PIPELINE_BOARD_TEST_ROOT", fixture: "pipeline-board" },
  "pipeline-commute": { url: "PIPELINE_COMMUTE_TEST_URL", root: "PIPELINE_COMMUTE_TEST_ROOT", fixture: "pipeline-commute" },
  "pipeline-inline-status": { url: "PIPELINE_STATUS_TEST_URL", root: "PIPELINE_STATUS_TEST_ROOT", fixture: "pipeline-status" },
  "pipeline-report-states": { url: "PIPELINE_REPORT_STATES_TEST_URL", root: "PIPELINE_REPORT_STATES_TEST_ROOT", fixture: "pipeline-report-states" },
  "pipeline-return": { url: "PIPELINE_RETURN_TEST_URL", root: "PIPELINE_RETURN_TEST_ROOT", fixture: "pipeline-status" },
  "pipeline-row-rerender": { url: "PIPELINE_ROW_RERENDER_TEST_URL", root: "PIPELINE_ROW_RERENDER_TEST_ROOT", fixture: "pipeline-status" },
  "pipeline-views": { url: "PIPELINE_VIEWS_TEST_URL", root: "PIPELINE_VIEWS_TEST_ROOT", fixture: "pipeline-status" },
  "pipeline-window": { url: "PIPELINE_WINDOW_TEST_URL", root: "PIPELINE_WINDOW_TEST_ROOT", fixture: "tracker-window" },
  "report-rescore": { url: "REPORT_RESCORE_TEST_URL", fixture: "report-print" },
  "proxy-gate": { url: "PROXY_GATE_TEST_URL", fixture: "blank" },
  "repeated-number-followups": { url: "FOLLOWUPS_REPEATED_TEST_URL", fixture: "pipeline-status" },
  "report-print": { url: "REPORT_PRINT_TEST_URL", root: "REPORT_PRINT_TEST_ROOT", fixture: "report-print" },
  "shortlist-score-one": { url: "SHORTLIST_SCORE_ONE_TEST_URL", fixture: "inbox-undo" },
  "sidebar-hidden-overlap": { url: "SIDEBAR_HIDDEN_TEST_URL", fixture: "pipeline-long" },
  "skip-link": { url: "SKIP_LINK_TEST_URL", fixture: "blank" },
  "today-followups-reload": { url: "TODAY_FOLLOWUPS_TEST_URL", fixture: "pipeline-status" },
  "today-repeated-number": { url: "TODAY_REPEATED_TEST_URL", root: "TODAY_REPEATED_TEST_ROOT", fixture: "pipeline-status" },
  "tracker-keys": { url: "TRACKER_KEYS_TEST_URL", root: "TRACKER_KEYS_TEST_ROOT", fixture: "tracker-keys" },
  "tracker-search": { url: "TRACKER_SEARCH_TEST_URL", root: "TRACKER_SEARCH_TEST_ROOT", fixture: "pipeline-status" },
  "unsaved-text-kept": { url: "UNSAVED_TEXT_TEST_URL", root: "UNSAVED_TEXT_TEST_ROOT", fixture: "pipeline-status" },
  "worker-feedback": { url: "WORKER_FEEDBACK_TEST_URL", fixture: "blank" },
  "worker-gates": { url: "WORKER_GATE_TEST_URL", fixture: "inbox-undo" },
  "worker-navigation": { url: "WORKER_NAVIGATION_TEST_URL", fixture: "inbox-undo" },
};

// Every var any suite reads, so a value from the caller's shell cannot point a
// suite at some other server.
const SUITE_VARS = Object.values(SUITES).flatMap((s) => [s.url, s.root].filter(Boolean));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function makeRoot(fixture) {
  const result = spawnSync(process.execPath, [path.join(FIXTURES, `${fixture}.mjs`)], { encoding: "utf8", env: process.env });
  if (result.status !== 0) throw new Error(`fixture ${fixture} failed: ${result.stderr || result.error?.message}`);
  return result.stdout.trim();
}

const WINDOWS = process.platform === "win32";

// detached, so the server and the next process server.mjs spawns share a
// process group that stop() can signal in one call. Not on Windows: there
// detached gives the child a console window of its own, one per suite, and
// there is no process group to signal; stop() kills the tree instead.
function startServer(root, port, log) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, NEXT_TELEMETRY_DISABLED: "1", CAREER_OPS_DOCUMENTS_DIR: path.join(root, "documents") };
  for (const name of ["CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER", ...SUITE_VARS]) delete env[name];
  // Empty, not deleted: Next fills a missing key from web/.env.local, and an
  // allowlist there would let proxy-gate's foreign requests through.
  env.CAREER_OPS_ALLOWED_ORIGINS = "";
  env.CAREER_OPS_WEB_ALLOWED_HOSTS = "";
  // Company logos get a fixed answer instead of a lookup at Google, so no suite
  // depends on the internet for them, and the usage meter gets one instead of
  // asking the developer's own Claude. NODE_OPTIONS also reaches the next
  // process, which server.mjs spawns.
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --import ${FAVICON_STUB} --import ${USAGE_STUB}`.trim();
  const child = spawn(process.execPath, ["server.mjs", "start", "-p", String(port)], {
    cwd: WEB, env, detached: !WINDOWS, windowsHide: true, stdio: ["ignore", log, log],
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, exited };
}

// server.mjs also starts a PDF helper in a process group of its own. On macOS and
// Linux stop() does not reach it, and it would wait 30 minutes for work. A socket
// of its own per server lets stopSharedPdfServer() find that helper and no other:
// both read the name from this variable. The socket and its pid file go in a new
// folder only this user can open, because /tmp is shared on Linux. The names are
// short, because a socket path is capped near 104 bytes. A Windows pipe is not a
// file, so there only the folder's name is used. Returns the folder.
function useOwnPdfSocket() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "co-pdf-"));
  process.env.CAREER_OPS_PDF_SOCKET = WINDOWS ? `\\\\.\\pipe\\${path.basename(dir)}` : path.join(dir, "pdf.sock");
  return dir;
}

async function waitReady(url, server) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let gone = null;
  server.exited.then((how) => { gone = how; });
  while (Date.now() < deadline) {
    if (gone) throw new Error(`server exited before it answered (code ${gone.code}, signal ${gone.signal})`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      await response.body?.cancel();
      if (response.status < 500) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`server did not answer ${url} within ${READY_TIMEOUT_MS / 1000}s`);
}

// A negative pid (the process group) is POSIX only. On Windows that kill
// throws, the server and its next child kept running after every suite, so
// taskkill /T ends the tree from the server's pid down.
async function stop(server) {
  if (WINDOWS) {
    if (server.child.exitCode !== null || server.child.signalCode !== null) return;
    spawnSync("taskkill", ["/PID", String(server.child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    await Promise.race([server.exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    return;
  }
  try { process.kill(-server.child.pid, "SIGTERM"); } catch { return; }
  const timer = setTimeout(() => { try { process.kill(-server.child.pid, "SIGKILL"); } catch { /* gone */ } }, 10_000);
  await server.exited;
  clearTimeout(timer);
}

// Echoes the suite's output and returns it, so the summary counts can be read.
function runSuite(file, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=spec", file], {
      cwd: WEB, env, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => { out += chunk; process.stdout.write(chunk); });
    }
    // close, not exit: exit can fire before the last of stdout arrives, and
    // the summary counts are read from the end of it.
    child.once("close", (code) => resolve({ code, out }));
  });
}

function count(out, label) {
  const match = out.match(new RegExp(`^ℹ ${label} (\\d+)$`, "m"));
  return match ? Number(match[1]) : null;
}

const onDisk = fs.readdirSync(LIB).filter((f) => f.endsWith(".browser.test.mjs")).map((f) => f.replace(/\.browser\.test\.mjs$/, "")).sort();
const unlisted = onDisk.filter((name) => !SUITES[name]);
const stale = Object.keys(SUITES).filter((name) => !onDisk.includes(name));
if (unlisted.length || stale.length) {
  if (unlisted.length) console.error(`❌ not in tests/browser-suites.mjs SUITES, so they would never run: ${unlisted.join(", ")}`);
  if (stale.length) console.error(`❌ in SUITES but no tests/lib/<name>.browser.test.mjs exists: ${stale.join(", ")}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(WEB, ".next", "BUILD_ID"))) {
  console.error("❌ no production build in .next/ — run `npm run build` first");
  process.exit(1);
}

const filter = process.argv[2];
const selected = Object.keys(SUITES).filter((name) => !filter || name.includes(filter));
if (selected.length === 0) {
  console.error(`❌ no browser suite name contains "${filter}"`);
  process.exit(1);
}

// One run of one suite on a fresh data root and server. Returns null when it
// passed, else what went wrong and whether a second run could change that: a
// suite that skips or runs nothing does so every time, so only a failing exit
// or a server that would not start is retried.
async function attempt(name) {
  const suite = SUITES[name];
  const file = path.join("tests", "lib", `${name}.browser.test.mjs`);
  let root;
  let server;
  let pdfDir;
  let logPath;
  let problem = null;
  try {
    root = makeRoot(suite.fixture);
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    logPath = path.join(root, "..", `${path.basename(root)}-server.log`);
    const log = fs.openSync(logPath, "w");
    pdfDir = useOwnPdfSocket();
    server = startServer(root, port, log);
    fs.closeSync(log);
    await waitReady(url, server);
    // Asked once, because a stub that no longer loads would go unnoticed: in CI
    // the real route gives the same answer. The app has no such page, so without
    // the stub this is a 404 and not a lookup through the developer's Claude.
    const stub = await fetch(`${url}/__usage-stub`);
    if (!stub.ok) throw new Error("the server did not load tests/helpers/usage-stub.mjs");
    // FORCE_COLOR=0: an inherited FORCE_COLOR colors the reporter's summary
    // lines, and count() would then find no tests.
    const env = { ...process.env, [REQUIRE_WEB_SERVER_ENV]: "1", FORCE_COLOR: "0" };
    for (const name of SUITE_VARS) delete env[name];
    env[suite.url] = url;
    if (suite.root) env[suite.root] = root;
    const { code, out } = await runSuite(file, env);
    const tests = count(out, "tests");
    const skipped = count(out, "skipped");
    const todo = count(out, "todo");
    // Skips first: a run that both skipped and failed must not be cleared by a
    // clean retry.
    if (skipped > 0 || todo > 0) problem = { message: `${skipped ?? "?"} skipped, ${todo ?? "?"} todo — a skip here is a failure`, retryable: false };
    else if (code !== 0) problem = { message: `exited ${code}`, retryable: true };
    else if (!tests) problem = { message: "ran no tests", retryable: false };
    else if (skipped === null || todo === null) problem = { message: "the reporter printed no skipped/todo counts", retryable: false };
  } catch (err) {
    problem = { message: err.message, retryable: true };
  } finally {
    if (server) await stop(server);
    if (pdfDir) {
      await stopSharedPdfServer();
      // Except on Windows, a helper that is still starting finds no folder for its
      // socket and exits.
      fs.rmSync(pdfDir, { recursive: true, force: true, maxRetries: 5 });
    }
    if (problem && logPath && fs.existsSync(logPath)) {
      console.log(`--- ${name} server log ---\n${fs.readFileSync(logPath, "utf8").slice(-8_000)}`);
    }
    if (logPath) fs.rmSync(logPath, { force: true });
    if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  return problem;
}

// A failing suite gets one more run, on a new root and server, because a slow
// runner can still trip a suite that is otherwise green. A suite that fails
// twice fails the run, and one that passes only on the second try is named in
// the summary and, on GitHub Actions, as a warning annotation.
const failures = [];
const flaky = [];
for (const name of selected) {
  console.log(`\n▶ ${name}`);
  const first = await attempt(name);
  if (!first) continue;
  if (!first.retryable) { failures.push(`${name}: ${first.message}`); continue; }
  console.log(`\n↻ ${name} failed (${first.message}); running it once more on a new server`);
  const second = await attempt(name);
  if (second) failures.push(`${name}: ${second.message} (and ${first.message} on the first run)`);
  else flaky.push(`${name}: ${first.message} on the first run, passed on the second`);
}

console.log("");
if (flaky.length) {
  console.log(`⚠️  ${flaky.length} browser suite(s) passed only on a second run:\n  ${flaky.join("\n  ")}`);
  if (process.env.GITHUB_ACTIONS === "true") {
    for (const line of flaky) console.log(`::warning title=Flaky browser suite::${line}`);
  }
}
if (failures.length) {
  console.error(`❌ ${failures.length} of ${selected.length} browser suites failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`✅ ${selected.length} browser suites ran against a live server, none skipped`);
