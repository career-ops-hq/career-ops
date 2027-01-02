// /api/run after the worker answers, with the data root outside the checkout
// (#8589). Four core calls run only past that point: persistEvaluation and
// renderAndMarkPdf spawn checkout scripts, materializeTailoredCv loads and runs
// them, and resolveCvTemplate picks the template that build uses. Each takes
// the checkout as an argument. Pointing any of them at the data root broke
// nothing in the suites before this file, because no test got a worker to answer.
//
// The real handler runs, with process.cwd() at <checkout>/web and
// CAREER_OPS_CODE_ROOT unset, the way `next start` runs it. The CLI lookup,
// the worker spawn and the JD prefetch are stubbed; so is the `spawn` the route
// hands to persistEvaluation and renderAndMarkPdf, which records each script
// and answers for it. No AI CLI, Chromium or network is touched.
// materializeTailoredCv's own build-cv-html.mjs run is real: that is where the
// template choice shows up.
//
// Run (from web/):  node --test tests/lib/run-route-split-root.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const WEB = fileURLToPath(new URL("../../", import.meta.url));
const CHECKOUT = path.resolve(WEB, "..");
const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "co-run-split-root-")));

process.chdir(WEB);
const savedEnv = {};
for (const key of ["CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE", "CAREER_OPS_TRACKER"]) {
  savedEnv[key] = process.env[key];
  delete process.env[key];
}
process.env.CAREER_OPS_ROOT = DATA;
after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(DATA, { recursive: true, force: true });
});

const cliStub = `export const resolveCliOrFallback = () => ({ spec: { id: "claude", name: "Claude" }, binPath: "/fixture/never-run" });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
// The worker: streams the answer globalThis.__workerAnswer holds, then exits 0.
const workerStub = `import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
export function spawnHeadlessCli() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = null;
  child.pid = 0;
  child.kill = () => true;
  setTimeout(() => {
    child.stdout.end(globalThis.__workerAnswer);
    child.stderr.end();
    setTimeout(() => child.emit("close", 0, null), 20);
  }, 5);
  return child;
}`;
const realPrefetch = new URL("../../src/lib/jd-prefetch.mjs", import.meta.url).href;
const prefetchStub = `export { isTruncatedJd } from ${JSON.stringify(realPrefetch)};
export async function prefetchJd() { return null; }`;
// Only route.ts gets this spawn. cv-from-json.mjs and the core keep the real one.
const childProcessStub = `export * from "node:child_process";
export function spawn(...args) { return globalThis.__routeSpawn(...args); }`;
register(`data:text/javascript,${encodeURIComponent(`
  const stubs = ${JSON.stringify({ "@/lib/clis": cliStub, "@/lib/spawn-cli.mjs": workerStub, "@/lib/jd-prefetch.mjs": prefetchStub })};
  const childProcessStub = ${JSON.stringify(childProcessStub)};
  export function resolve(specifier, context, nextResolve) {
    const asData = (src) => ({ url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true });
    if (Object.hasOwn(stubs, specifier)) return asData(stubs[specifier]);
    if (specifier === "node:child_process" && context.parentURL?.endsWith("/src/app/api/run/route.ts")) return asData(childProcessStub);
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const { EventEmitter } = await import("node:events");
const { PassThrough } = await import("node:stream");

/** Every script the route spawned, with its cwd. */
let launches = [];
/** What generate-pdf.mjs prints when it rejects the CV; empty when it delivers a PDF. */
let rejection = "";
globalThis.__routeSpawn = (execPath, args, options) => {
  const script = args[0];
  launches.push({ script, cwd: options?.cwd });
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdin.resume();
  child.kill = () => true;
  let stdout = "";
  const name = path.basename(script);
  if (name === "reserve-report-num.mjs" && !args.includes("--release")) stdout = "001\n";
  const rejected = name === "generate-pdf.mjs" ? rejection : "";
  if (name === "generate-pdf.mjs" && !rejected) fs.writeFileSync(args[2], "%PDF-1.4\n% fixture\n");
  if (name === "merge-tracker.mjs") {
    // As the real one does: a row for the addition, which leaves the folder.
    const dir = path.join(DATA, "batch", "tracker-additions");
    for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      fs.rmSync(path.join(dir, file));
      fs.writeFileSync(path.join(DATA, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-11-01 | Fixture Co | Analyst | 4.2/5 | Evaluated | ❌ | [001](../reports/001-fixture-co-2026-11-01.md) |  | https://jobs.example.test/fixture/2 |\n");
    }
  }
  if (name === "mark-pdf-ready.mjs") stdout = JSON.stringify({ ok: true }) + "\n";
  setTimeout(() => {
    child.stdout.end(stdout);
    child.stderr.end(rejected);
    setTimeout(() => child.emit("close", rejected ? 1 : 0, null), 5);
  }, 5);
  return child;
};

const { POST } = await import("../../src/app/api/run/route.ts");
const { trackerTsvLine } = await import("../../src/lib/report-persist.mjs");

const TEMPLATE_MARKER = '<meta name="career-ops-fixture" content="data-root-user-template">';

const CV_MD = `# Fixture Candidate

## Experience

### Globex -- Remote

**Analyst**
2020 - 2024

- Shipped the weekly report

### Initech -- Remote

**Associate**
2016 - 2019

- Filed the numbers
`;

const PAYLOAD = {
  lang: "en",
  page_format: "letter",
  candidate: { name: "Fixture Candidate", title: "Analyst", email: "fixture.example", location: "Example City" },
  summary: "Analyst who ships the weekly report.",
  competencies: ["Weekly reporting"],
  experience: [
    { company: "Globex", role: "Analyst", location: "Remote", dates: "2020 - 2024", bullets: ["Shipped the weekly report"] },
    { company: "Initech", role: "Associate", location: "Remote", dates: "2016 - 2019", bullets: ["Filed the numbers"] },
  ],
  education: [{ title: "BSc Reports", org: "Example University", year: "2016" }],
  skills: [{ category: "Tools", items: "Spreadsheets" }],
};

const REPORT = `# Evaluation: Fixture Co — Analyst

## Machine Summary
\`\`\`yaml
company: "Fixture Co"
role: "Analyst"
score: 4.2
via: null
\`\`\`

## A) Role Summary
A fictional role.
`;

// The data root, outside the checkout: a CV, a profile that selects a user-layer
// template, that template under data/templates/, and one report to tailor from.
fs.writeFileSync(path.join(DATA, "cv.md"), CV_MD);
fs.mkdirSync(path.join(DATA, "config"));
fs.writeFileSync(path.join(DATA, "config", "profile.yml"), "candidate:\n  full_name: Fixture Candidate\ncv:\n  template: fixture\n");
fs.mkdirSync(path.join(DATA, "data", "templates"), { recursive: true });
const baseTemplate = fs.readFileSync(path.join(CHECKOUT, "templates", "cv-template.html"), "utf8");
assert.match(baseTemplate, /<head>/, "the base template still has a <head> to mark");
fs.writeFileSync(path.join(DATA, "data", "templates", "cv-template.fixture.html"), baseTemplate.replace("<head>", `<head>\n${TEMPLATE_MARKER}`));
fs.mkdirSync(path.join(DATA, "reports"));
fs.writeFileSync(path.join(DATA, "reports", "001-fixture-co-2026-11-01.md"), REPORT);
fs.mkdirSync(path.join(DATA, "output"));

assert.equal(path.relative(CHECKOUT, DATA).startsWith(".."), true, "the data root must sit outside the checkout");

async function runEvents(kind, input, answer) {
  launches = [];
  globalThis.__workerAnswer = answer;
  const response = await POST(new Request("http://fixture.invalid/api/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, cliId: "claude", input }),
  }));
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function run(kind, input, answer) {
  const events = await runEvents(kind, input, answer);
  assert.equal(events.some((e) => e.type === "error"), false, `run errored: ${JSON.stringify(events.filter((e) => e.type === "error"))}`);
  assert.ok(events.some((e) => e.type === "done"), `run never finished: ${JSON.stringify(events)}`);
  return events;
}

const inCheckout = (script) => path.join(CHECKOUT, script);

test("an evaluate run saves its report with the checkout's scripts, run from the data root", async () => {
  const events = await run("evaluate", "https://jobs.example.test/fixture/1", `<<report-md>>\n${REPORT}<</report-md>>\n`);
  assert.deepEqual(launches, [
    { script: inCheckout("reserve-report-num.mjs"), cwd: DATA },
    { script: inCheckout("persist-evaluation-report.mjs"), cwd: DATA },
    { script: inCheckout("merge-tracker.mjs"), cwd: DATA },
    { script: inCheckout("reserve-report-num.mjs"), cwd: DATA },
  ]);
  assert.equal("verdict" in events.find((e) => e.type === "done"), false, "the page keeps the run's own score");
});

test("an evaluate run that finishes an interrupted save sends the kept report's number and score", async () => {
  const url = "https://jobs.example.test/fixture/2";
  const additions = path.join(DATA, "batch", "tracker-additions");
  fs.mkdirSync(additions, { recursive: true });
  fs.writeFileSync(path.join(additions, "001-fixture-co.tsv"), trackerTsvLine({
    num: "001", today: "2026-11-01", company: "Fixture Co", role: "Analyst", score: "4.2/5",
    reportFile: "001-fixture-co-2026-11-01.md", notes: "", via: null, url,
  }));
  const second = REPORT.replace("score: 4.2", "score: 3.1");
  const events = await run("evaluate", url, `<<report-md>>\n${second}<</report-md>>\nVERDICT: 3.1/5 — Second opinion\n`);
  const done = events.find((e) => e.type === "done");
  assert.equal(done.reportN, 1);
  assert.equal(done.verdict, "VERDICT: 4.2/5 — Earlier evaluation kept, report 001");
  assert.ok(events.some((e) => e.type === "text" && /this run's report was not saved/.test(e.text)));
  assert.equal(launches.some(({ script }) => script === inCheckout("persist-evaluation-report.mjs")), false);
});

test("a pdf run builds from the checkout, fills the data root's cv.template and renders with the checkout's scripts", async () => {
  await run("pdf", "1", `<<cv-json format="letter">>\n${JSON.stringify(PAYLOAD)}\n<</cv-json>>\n`);
  assert.deepEqual(launches, [
    { script: inCheckout("generate-pdf.mjs"), cwd: CHECKOUT },
    { script: inCheckout("mark-pdf-ready.mjs"), cwd: CHECKOUT },
  ]);
  const html = fs.readdirSync(path.join(DATA, "output")).filter((f) => f.endsWith(".html"));
  assert.equal(html.length, 1, `expected one tailored HTML in output/, got ${JSON.stringify(html)}`);
  const tailored = fs.readFileSync(path.join(DATA, "output", html[0]), "utf8");
  assert.ok(tailored.includes(TEMPLATE_MARKER), "the tailored CV was not built from data/templates/cv-template.fixture.html");
  assert.ok(tailored.includes("Shipped the weekly report"), "the tailored CV carries the worker's payload");
});

test("a pdf run whose CV is rejected streams the reason and where the draft was kept", async () => {
  rejection = '❌ PDF generation failed: Voice check failed: "proven track record".';
  let events;
  try {
    events = await runEvents("pdf", "1", `<<cv-json format="letter">>\n${JSON.stringify(PAYLOAD)}\n<</cv-json>>\n`);
  } finally {
    rejection = "";
  }
  assert.equal(events.some((e) => e.type === "done"), false);
  const { msg } = events.find((e) => e.type === "error");
  assert.match(msg, /proven track record/);
  const draft = /output\/diagnostics\/001-fixture-co-cv-draft-\d{4}-\d{2}-\d{2}\.html$/.exec(msg)?.[0];
  assert.ok(draft, `no draft path in: ${msg}`);
  assert.ok(fs.readFileSync(path.join(DATA, draft), "utf8").includes("Shipped the weekly report"));
});
