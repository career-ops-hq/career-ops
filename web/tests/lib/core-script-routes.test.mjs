// The routes that execFile a core script directly bypass spawnHeadlessCli, so
// its windowsHide does not reach them (#3809). Each has to spell the
// Windows-safe launch itself, and two of them (doctor, portals/verify) have to
// report a failed child as a failure. #4253 fixed four of these routes and
// missed six (stats, patterns, upskill, quiet-companies, company-history,
// keyword-match), which kept launching bare "node" with an inherited console,
// so a census below keeps the routes driven here equal to every route that
// calls execFile.
//
// The Windows half of #3809: a long-lived dev server whose console has gone
// stale kills every child at DLL init with 0xC0000142 — no stdout, no stderr.
// The doctor route read that silence as `{}` and answered "fully set up"
// (available:true, onboardingNeeded:false, missing:[]) for a user with no
// cv.md. It now answers available:false; the onboarding banner reads only
// onboardingNeeded, so it still hides on that answer, as it did before.
// portals/verify dropped the error the same way and rendered an empty sweep
// as "0 broken".
//
// Driven for real: the handlers are imported under the @/ loader, the core
// scripts they run are stand-ins in a temp checkout (CAREER_OPS_CODE_ROOT), and
// node:child_process.execFile is wrapped so each launch is recorded and then
// performed. That console failure itself cannot be reproduced off Windows,
// so the stand-ins exit the way it does: non-zero, and silent.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { listTree } from "../../../lib/walk-tree.mjs";
import "../helpers/web-ts-alias-loader.mjs";

const codeRoot = mkdtempSync(join(tmpdir(), "co-core-routes-code-"));
const dataRoot = mkdtempSync(join(tmpdir(), "co-core-routes-data-"));
const ENV_KEYS = ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const realExecFile = childProcess.execFile;
const launches = [];

before(() => {
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_ROOT = dataRoot;
  // Would each pull a read back out of the sandbox.
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  // portals/verify answers "not configured" without ever spawning when there is
  // no portals.yml; the stand-in verifier never reads it.
  writeFileSync(join(dataRoot, "portals.yml"), "tracked_companies: []\n");
  childProcess.execFile = function recordingExecFile(file, args, options, callback) {
    launches.push({ file, script: args?.[0], args, options });
    return realExecFile.call(this, file, args, options, callback);
  };
  syncBuiltinESMExports();
});

after(() => {
  childProcess.execFile = realExecFile;
  syncBuiltinESMExports();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(codeRoot, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
});

/** Write the stand-in for a core script into the temp checkout. */
function standIn(name, body) {
  writeFileSync(join(codeRoot, `${name}.mjs`), body);
}

/** Run a handler; return its JSON body and the launches it made. */
async function call(handler, req) {
  launches.length = 0;
  const res = await handler(req);
  return { body: await res.json(), launches: [...launches] };
}

const route = (p) => import(`@/app/api/${p}/route.ts`);

// ---------------------------------------------------------------------------
// Launch: the very Node serving the page, never a console it could inherit.
// ---------------------------------------------------------------------------

test("all four core-script routes launch with process.execPath and windowsHide", async () => {
  // Given each core script answers normally
  standIn("doctor", 'console.log(JSON.stringify({ onboardingNeeded: false, missing: [], warnings: [] }));');
  standIn("followup-cadence", 'console.log(JSON.stringify({ entries: [], metadata: {}, cadenceDefaults: {} }));');
  standIn("verify-portals", 'console.log("  ✅ Acme — greenhouse/acme (3 live)");');

  const { GET: doctor } = await route("doctor");
  const { GET: followups } = await route("followups");
  const { GET: cadence } = await route("followups/cadence");
  const { GET: verify } = await route("portals/verify");

  // When each route runs
  const runs = [
    ["doctor", await call(doctor)],
    ["followup-cadence", await call(followups, new Request("http://localhost/api/followups"))],
    ["followup-cadence", await call(cadence)],
    ["verify-portals", await call(verify)],
  ];

  // Then each launched its script exactly once, with the binary serving this
  // process (bare "node" is whatever PATH finds first) and without a console.
  for (const [script, { launches: made }] of runs) {
    assert.equal(made.length, 1, `${script}: one launch`);
    assert.equal(made[0].script, join(codeRoot, `${script}.mjs`));
    assert.equal(made[0].file, process.execPath, `${script}: launched with process.execPath`);
    assert.equal(made[0].options?.windowsHide, true, `${script}: launched with windowsHide`);
  }
});

test("the six analytics routes launch with process.execPath and windowsHide", async () => {
  // Given each core script answers with a JSON payload, and keyword-match has
  // a report to resolve (it never launches without one)
  for (const name of ["stats", "analyze-patterns", "upskill", "rejection-latency", "company-history", "keyword-match"]) {
    standIn(name, "console.log(JSON.stringify({}));");
  }
  mkdirSync(join(dataRoot, "reports"), { recursive: true });
  writeFileSync(join(dataRoot, "reports", "001-acme-2026-10-01.md"), "# Acme\n");

  const { GET: stats } = await route("stats");
  const { GET: patterns } = await route("patterns");
  const { GET: upskill } = await route("upskill");
  const { GET: quiet } = await route("quiet-companies");
  const { GET: history } = await route("company-history");
  const { GET: keywords } = await route("keyword-match");

  // When each route runs
  const runs = [
    ["stats", await call(stats)],
    ["analyze-patterns", await call(patterns)],
    ["upskill", await call(upskill)],
    ["rejection-latency", await call(quiet)],
    ["company-history", await call(history, new Request("http://localhost/api/company-history?company=Acme"))],
    ["keyword-match", await call(keywords, new Request("http://localhost/api/keyword-match?report=1"))],
  ];

  // Then each launched its script once, with this process's Node binary and
  // no console to inherit
  for (const [script, { launches: made }] of runs) {
    assert.equal(made.length, 1, `${script}: one launch`);
    assert.equal(made[0].script, join(codeRoot, `${script}.mjs`));
    assert.equal(made[0].file, process.execPath, `${script}: launched with process.execPath`);
    assert.equal(made[0].options?.windowsHide, true, `${script}: launched with windowsHide`);
  }
});

// Every route that calls execFile, found by reading the route tree. The tests
// above drive exactly these; a route added later that execFiles a core script
// fails here until it is driven there too. version execFiles git rather than a
// core script, so it is driven for the launch shape alone.
const DRIVEN_ROUTES = [
  "company-history",
  "doctor",
  "followups",
  "followups/cadence",
  "inbox",
  "keyword-match",
  "patterns",
  "portals/verify",
  "quiet-companies",
  "stats",
  "upskill",
  "version",
];

test("version launches its git probe with windowsHide", async () => {
  const { GET } = await route("version");
  const { launches: made } = await call(GET);
  assert.equal(made.length, 1, "version: one launch");
  assert.equal(made[0].file, "git", "version: launched git");
  assert.equal(made[0].script, "rev-parse", "version: asked for the short SHA");
  assert.equal(made[0].options?.windowsHide, true, "version: launched with windowsHide");
});

test("answers saves through the section writer with process.execPath and windowsHide", async () => {
  // Given a report with no Application Answers section yet, and a writer that
  // imports cleanly (so the save path is reached) and exits 0 when run
  standIn("application-answers", "export function parseApplicationAnswersSection() { return null; }");
  mkdirSync(join(dataRoot, "reports"), { recursive: true });
  writeFileSync(join(dataRoot, "reports", "1-acme.md"), "# Acme - Engineer\n\nSome report body.\n");
  const { POST } = await route("answers");
  const req = new Request("http://localhost/api/answers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ n: "1", base: "", questions: [{ question: "Why us?", answer: "fit" }] }),
  });
  const { body, launches: made } = await call(POST, req);
  assert.ok(body.ok, `answers: the save answered ok (${JSON.stringify(body)})`);
  assert.equal(made.length, 1, "answers: one launch");
  assert.equal(made[0].file, process.execPath, "answers: launched with the very Node serving the page");
  assert.match(String(made[0].script), /application-answers/, "answers: ran the section writer");
  // This writer has no applicationAnswersSectionIdentity, like an older checkout's
  assert.ok(!made[0].args.includes("--expect-section"), "answers: an older writer gets no option it would reject");
  assert.equal(made[0].options?.windowsHide, true, "answers: launched with windowsHide");
});

test("answers hands a full list to the writer whole", async () => {
  // Given a writer that keeps what it was sent
  const received = join(dataRoot, "received.json");
  standIn("application-answers", `import { readFileSync, writeFileSync } from "node:fs";
    export function parseApplicationAnswersSection() { return null; }
    if (process.argv.includes("--report")) writeFileSync(${JSON.stringify(received)}, readFileSync(0));`);
  mkdirSync(join(dataRoot, "reports"), { recursive: true });
  writeFileSync(join(dataRoot, "reports", "1-acme.md"), "# Acme - Engineer\n");
  const questions = Array.from({ length: 40 }, (_, i) => ({ question: `Pourquoi nous, ${i} ?`, answer: "Été 漢字 🙂 ".repeat(1_500) }));
  const { POST } = await route("answers");
  const { body } = await call(POST, new Request("http://localhost/api/answers", { method: "POST", body: JSON.stringify({ n: "1", questions }) }));
  assert.ok(body.ok, JSON.stringify(body).slice(0, 200));
  assert.deepEqual(JSON.parse(readFileSync(received, "utf8")).freeText, questions);
});

test("answers reports why the writer failed, also when it never read them", async () => {
  // More than a pipe holds, so the route is still sending when the writer is gone
  const questions = [{ question: "Why us?", answer: "fit ".repeat(5_000) }, ...Array.from({ length: 30 }, (_, i) => ({ question: `Q${i}`, answer: "fit ".repeat(5_000) }))];
  mkdirSync(join(dataRoot, "reports"), { recursive: true });
  writeFileSync(join(dataRoot, "reports", "1-acme.md"), "# Acme - Engineer\n");
  const { POST } = await route("answers");
  for (const [script, error] of [
    ['console.error("report is busy"); process.exit(1);', "could not save: report is busy"],
    ["process.exit(1);", "could not save: the save script failed"],
  ]) {
    standIn("application-answers", `export function parseApplicationAnswersSection() { return null; }
      if (process.argv.includes("--report")) { ${script} }`);
    const { body } = await call(POST, new Request("http://localhost/api/answers", { method: "POST", body: JSON.stringify({ n: "1", questions }) }));
    assert.deepEqual(body, { error });
  }
});

test("inbox runs the queue CLI with process.execPath and windowsHide", async () => {
  standIn("agent-inbox", "");
  const { POST } = await route("inbox");
  const req = new Request("http://localhost/api/inbox", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "add", request: "evaluate Acme" }),
  });
  const { body, launches: made } = await call(POST, req);
  assert.ok(body.ok, `inbox: add answered ok (${JSON.stringify(body)})`);
  assert.equal(made.length, 1, "inbox: one launch");
  assert.equal(made[0].file, process.execPath, "inbox: launched with the very Node serving the page");
  assert.match(String(made[0].script), /agent-inbox/, "inbox: ran the inbox script");
  assert.equal(made[0].options?.windowsHide, true, "inbox: launched with windowsHide");
});

test("census: the routes driven above are every route that calls execFile", () => {
  const apiRoot = fileURLToPath(new URL("../../src/app/api", import.meta.url));
  const found = listTree(apiRoot, { match: /route\.ts$/ })
    .filter((f) => /\bexecFile\(/.test(readFileSync(f, "utf8")))
    .map((f) => relative(apiRoot, dirname(f)).split(sep).join("/"));
  // Premise: the walk sees the route tree at all
  assert.ok(found.includes("doctor"), `the census walk found no doctor route under ${apiRoot}`);
  assert.deepEqual(found.sort(), DRIVEN_ROUTES);
});

// ---------------------------------------------------------------------------
// doctor: "the check didn't answer" is never "you're all set up".
// ---------------------------------------------------------------------------

const UNAVAILABLE = { available: false, onboardingNeeded: false, missing: [], unpersonalized: [], warnings: [] };

test("doctor reports unavailable when its child fails without output", async () => {
  // Given the doctor dies the way 0xC0000142 kills it: non-zero, nothing printed
  standIn("doctor", "process.exit(1);");
  const { GET } = await route("doctor");
  // Then that is not a verdict, and certainly not "fully set up"
  assert.deepEqual((await call(GET)).body, UNAVAILABLE);
});

test("doctor reports unavailable when its child exits cleanly but prints nothing", async () => {
  standIn("doctor", "process.exit(0);");
  const { GET } = await route("doctor");
  assert.deepEqual((await call(GET)).body, UNAVAILABLE);
});

test("doctor reports unavailable when its child prints a verdict and then fails", async () => {
  // Given a well-formed verdict followed by a non-zero exit: the error alone
  // must decide, not the fact that the output happens to parse
  standIn(
    "doctor",
    'console.log(JSON.stringify({ onboardingNeeded: false, missing: [], warnings: [] })); process.exit(1);',
  );
  const { GET } = await route("doctor");
  assert.deepEqual((await call(GET)).body, UNAVAILABLE);
});

test("doctor reports unavailable when the payload carries no onboarding verdict", async () => {
  // Given JSON that parses but says nothing: `!!undefined` used to read it as
  // onboardingNeeded:false — the same false all-clear by another road
  standIn("doctor", 'console.log("{}");');
  const { GET } = await route("doctor");
  assert.deepEqual((await call(GET)).body, UNAVAILABLE);
});

test("doctor still relays a real verdict, including that onboarding is needed", async () => {
  // Given a healthy doctor that finds cv.md missing (a banner line before the
  // payload must not matter: the verdict is the last line)
  const unpersonalized = [{ path: "portals.yml", reason: "has no settings (empty or only comments)" }];
  const verdict = { onboardingNeeded: true, missing: ["cv.md"], unpersonalized, warnings: ["w"] };
  standIn("doctor", `console.log("banner"); console.log(JSON.stringify(${JSON.stringify(verdict)}));`);
  const { GET } = await route("doctor");
  assert.deepEqual((await call(GET)).body, {
    available: true,
    onboardingNeeded: true,
    missing: ["cv.md"],
    unpersonalized,
    warnings: ["w"],
  });
});

// The verdict doctor.mjs prints, then exits 1 on, for a data root inside a
// plugin install copy (#7952).
const REFUSAL = "CAREER_OPS_ROOT points inside a Claude Code plugin install (/x), which Claude Code replaces on every plugin update.";
const refusedVerdict = (onboardingNeeded) => JSON.stringify({
  onboardingNeeded,
  missing: [],
  unpersonalized: [],
  warnings: [REFUSAL],
  dataRootError: { code: "CAREER_OPS_UNSAFE_DATA_ROOT", source: "CAREER_OPS_ROOT", root: "/x" },
});

test("doctor relays the refusal of a data root inside a plugin install, which it reports by exiting 1 (#7952)", async () => {
  // Given a data root that careerOpsRoot() refuses, and a doctor that reports it
  const cfg = mkdtempSync(join(tmpdir(), "co-core-routes-cfg-"));
  const refused = join(cfg, "plugins", "cache", "career-ops");
  mkdirSync(refused, { recursive: true });
  const saved = { root: process.env.CAREER_OPS_ROOT, cfg: process.env.CLAUDE_CONFIG_DIR };
  process.env.CAREER_OPS_ROOT = refused;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  standIn("doctor", `console.log(${JSON.stringify(refusedVerdict(true))}); process.exit(1);`);
  try {
    const { GET } = await route("doctor");
    // Then the route neither throws building doctor's env nor hides the verdict
    assert.deepEqual((await call(GET)).body, {
      available: true,
      onboardingNeeded: true,
      missing: [],
      unpersonalized: [],
      warnings: [REFUSAL],
    });
  } finally {
    process.env.CAREER_OPS_ROOT = saved.root;
    if (saved.cfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved.cfg;
    rmSync(cfg, { recursive: true, force: true });
  }
});

test("doctor still reports unavailable for a failed run whose refusal verdict claims no onboarding", async () => {
  // The exception covers the refusal only as doctor writes it: needing onboarding
  standIn("doctor", `console.log(${JSON.stringify(refusedVerdict(false))}); process.exit(1);`);
  const { GET } = await route("doctor");
  assert.deepEqual((await call(GET)).body, UNAVAILABLE);
});

// ---------------------------------------------------------------------------
// followups: a cadence run that failed is a 500 with its reason, not "missing".
// ---------------------------------------------------------------------------

/** Run the followups handler; return its status and JSON body. */
async function followupsGet() {
  const { GET } = await route("followups");
  const res = await GET(new Request("http://localhost/api/followups?full=1"));
  return { status: res.status, body: await res.json() };
}

test("followups relays the cadence script's own JSON error with a 500", async () => {
  // Given followup-cadence.mjs prints its {error} and exits 1, as it does on a
  // tracker it cannot read
  standIn("followup-cadence", 'console.log(JSON.stringify({ error: "tracker unreadable: EACCES" })); process.exit(1);');
  // Then the route answers with that reason, not available:false
  assert.deepEqual(await followupsGet(), { status: 500, body: { error: "tracker unreadable: EACCES" } });
});

test("followups names a crash from stderr when there is no JSON error", async () => {
  // Given the script dies at import: Node prints the error, a stack, and ends
  // stderr with its version banner
  standIn("followup-cadence", 'import "career-ops-dependency-that-is-not-installed";');
  const { status, body } = await followupsGet();
  assert.equal(status, 500);
  assert.match(body.error, /^followup-cadence\.mjs exit code 1: Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package 'career-ops-dependency/);
});

test("followups reports a silent failed run as a 500 with its exit code", async () => {
  standIn("followup-cadence", "process.exit(1);");
  assert.deepEqual(await followupsGet(), { status: 500, body: { error: "followup-cadence.mjs exit code 1" } });
});

test("followups answers available:false only when the script is missing", async () => {
  rmSync(join(codeRoot, "followup-cadence.mjs"));
  const { status, body } = await followupsGet();
  assert.equal(status, 200);
  assert.equal(body.available, false);
});

// ---------------------------------------------------------------------------
// portals/verify: a sweep that did not finish is a failure, not "0 broken".
// ---------------------------------------------------------------------------

test("portals/verify reports a failed sweep instead of an empty, healthy list", async () => {
  // Given the verifier fails and says why on stderr
  standIn("verify-portals", 'console.error("verify-portals failed: boom"); process.exit(1);');
  const { GET } = await route("portals/verify");
  const { body } = await call(GET);
  // Then the route says it has no answer, and carries the reason
  assert.equal(body.available, false);
  assert.deepEqual(body.companies, []);
  assert.equal(body.error, "verify-portals failed: boom");
});

test("portals/verify names an uncaught crash, not Node's version banner", async () => {
  // Given the verifier dies at import (root deps not installed): Node prints
  // the error, a stack, and ends stderr with "Node.js vXX"
  standIn("verify-portals", 'import "career-ops-dependency-that-is-not-installed";');
  const { GET } = await route("portals/verify");
  const { body } = await call(GET);
  assert.equal(body.available, false);
  assert.match(body.error, /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package 'career-ops-dependency/);
});

test("portals/verify keeps how the run ended ahead of a stray warning", async () => {
  // Given a provider's routine warning is the last thing on stderr
  standIn("verify-portals", 'console.error("⚠️  eightfold: Acme stopped early on HTTP 429"); process.exit(1);');
  const { GET } = await route("portals/verify");
  const { body } = await call(GET);
  assert.equal(body.available, false);
  assert.equal(body.error, "exit code 1: ⚠️  eightfold: Acme stopped early on HTTP 429");
});

test("portals/verify does not pass off a partial sweep as the whole picture", async () => {
  // Given the verifier printed one company before it died: the ones it never
  // reached would be missing from the list rather than flagged as unknown
  standIn("verify-portals", 'console.log("  ✅ Acme — greenhouse/acme (3 live)"); process.exit(1);');
  const { GET } = await route("portals/verify");
  const { body } = await call(GET);
  assert.equal(body.available, false);
  assert.deepEqual(body.companies, []);
  assert.equal(body.error, "exit code 1");
});

test("portals/verify reports a silent verifier as a failure", async () => {
  // Given the 0xC0000142 shape again, and a clean-but-silent exit
  for (const script of ["process.exit(1);", "process.exit(0);"]) {
    standIn("verify-portals", script);
    const { GET } = await route("portals/verify");
    const { body } = await call(GET);
    assert.equal(body.available, false, script);
    assert.deepEqual(body.companies, [], script);
    assert.ok(body.error, `${script}: the failure carries a reason`);
  }
});

test("portals/verify still parses a completed sweep", async () => {
  standIn(
    "verify-portals",
    'console.log("verify-portals: portals.yml\\n");' +
      'console.log("  ✅ Acme — greenhouse/acme (3 live)");' +
      'console.log("  ❌ Globex — lever/globex (not found) — 404");',
  );
  const { GET } = await route("portals/verify");
  const { body } = await call(GET);
  assert.equal(body.available, true);
  assert.equal(body.configured, true);
  assert.equal(body.error, undefined);
  assert.deepEqual(
    body.companies.map((c) => [c.name, c.status]),
    [
      ["Acme", "live"],
      ["Globex", "broken"],
    ],
  );
});

test("portals/verify sizes the child timeout to the portals it will check (#8631)", async () => {
  // Given a portals.yml far past the old fixed 110 s limit (2,700 entries took
  // 2 min 18 s from the CLI), with one disabled entry the core never probes
  const portals = join(dataRoot, "portals.yml");
  const rows = Array.from({ length: 2000 }, (_, i) => `  - name: Co${i}\n    careers_url: https://example.com/${i}`);
  writeFileSync(portals, `tracked_companies:\n${rows.join("\n")}\n  - name: Off\n    enabled: false\njob_boards:\n  - name: Board\n`);
  standIn("verify-portals", 'console.log("  ✅ Acme — greenhouse/acme (3 live)");');
  try {
    const { GET } = await route("portals/verify");
    const { body, launches: made } = await call(GET);
    // Then the run completes, with a budget for 2,001 entries rather than 110 s
    assert.equal(body.available, true);
    assert.equal(made[0].options?.timeout, 2001 * 250);
  } finally {
    writeFileSync(portals, "tracked_companies: []\n");
  }
});

test("portals/verify timeout reports the limit and portal count and points to the CLI", async () => {
  // Given a verifier that never finishes inside the floor budget: shrink it by
  // wrapping execFile so the test does not wait 110 s
  standIn("verify-portals", "setTimeout(() => {}, 60_000);");
  const wrapped = childProcess.execFile;
  childProcess.execFile = function shortTimeout(file, args, options, callback) {
    return wrapped.call(this, file, args, { ...options, timeout: 200 }, callback);
  };
  syncBuiltinESMExports();
  try {
    const { GET } = await route("portals/verify");
    const { body } = await call(GET);
    assert.equal(body.available, false);
    assert.equal(
      body.error,
      "timed out after 110s checking 0 portals; run node verify-portals.mjs to check them all",
    );
  } finally {
    childProcess.execFile = wrapped;
    syncBuiltinESMExports();
  }
});
