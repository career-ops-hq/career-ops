// "Add a job URL" on the Pipeline page (#8752): a pasted posting URL loses its
// tracking params, a LinkedIn URL is read by the core's own lib/linkedin-url.mjs,
// and the row is written by the scanner's appendToPipeline(), so the CLI reads
// the same line and the same dedup decides "already here". Nothing is fetched.
//
// The URL rules run against the real core modules of this checkout; the route
// is driven for real under the @/ loader with a temp data root.
//
// Run (from web/, as `npm test` does):  node --test tests/lib/pipeline-add-url.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import {
  ADD_URL_INVALID,
  ADD_URL_LINKEDIN_NOT_POSTING,
  ADD_URL_LINKEDIN_NOTE,
  addUrlMessage,
  parseAddUrlRequest,
  pipelineUrlOffer,
} from "../../src/lib/core/pipeline-url.mjs";
import { parseInbox } from "../../src/lib/pipeline-table.mjs";
import { validateCaptureUrl } from "../../../jd-capture.mjs";
import { stripTrackingParams } from "../../../url-key.mjs";
import { linkedInCanonicalKey } from "../../../lib/linkedin-url.mjs";
import { canonicalLinkedInJobUrl } from "../../../lib/linkedin-import.mjs";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const CODE_ROOT = dirname(WEB);
const CORE = { validateCaptureUrl, stripTrackingParams, linkedInCanonicalKey, canonicalLinkedInJobUrl };
const ID = "4012345678";

const offerFor = (raw) => pipelineUrlOffer(raw, CORE);

// ── URL rules ────────────────────────────────────────────────────────────

test("LinkedIn tracking noise comes off: trk, refId, trackingId and the search wrapper", () => {
  for (const raw of [
    `https://www.linkedin.com/jobs/view/${ID}/?trk=public_jobs_topcard&refId=abc%3D%3D&trackingId=xyz`,
    `https://www.linkedin.com/jobs/view/senior-engineer-at-acme-${ID}?trk=eml`,
    `https://www.linkedin.com/comm/jobs/view/${ID}?trk=eml-job_card&trkEmail=eml-x`,
    `https://www.linkedin.com/jobs/search/?currentJobId=${ID}&keywords=engineer`,
    `https://uk.linkedin.com/jobs/view/${ID}`,
  ]) {
    const entry = offerFor(raw);
    assert.equal(entry.ok, true, raw);
    assert.equal(entry.url, `https://www.linkedin.com/jobs/view/${ID}`, raw);
    assert.equal(entry.linkedIn, true, raw);
  }
});

test("any other URL loses only the core's tracking params; its own query stays", () => {
  const gh = offerFor("https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=123&utm_source=x&utm_medium=y&gclid=z");
  assert.equal(gh.ok, true);
  assert.equal(gh.url, "https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=123");
  assert.equal(gh.linkedIn, false);
  const indeed = offerFor("https://www.indeed.com/viewjob?jk=abc123&trk=1");
  assert.equal(indeed.url, "https://www.indeed.com/viewjob?jk=abc123");
  const plain = offerFor("  https://jobs.ashbyhq.com/acme/5555  ");
  assert.equal(plain.url, "https://jobs.ashbyhq.com/acme/5555");
});

test("the LinkedIn rule is the shared module's, injected, not a copy", () => {
  const calls = [];
  const spy = { ...CORE, linkedInCanonicalKey: (raw) => (calls.push(raw), linkedInCanonicalKey(raw)) };
  const entry = pipelineUrlOffer(`https://www.linkedin.com/jobs/view/${ID}?trk=x`, spy);
  assert.equal(entry.ok, true);
  assert.ok(calls.length >= 1, "linkedInCanonicalKey decided the LinkedIn shape");
  // A lookalike host is not LinkedIn: the shared module anchors the host.
  const lookalike = offerFor(`https://notlinkedin.com/jobs/view/${ID}?trk=x`);
  assert.equal(lookalike.ok, true);
  assert.equal(lookalike.linkedIn, false);
  assert.equal(lookalike.url, `https://notlinkedin.com/jobs/view/${ID}`);

  const src = readFileSync(join(WEB, "src", "lib", "core", "pipeline-url.mjs"), "utf8");
  const loader = readFileSync(join(WEB, "src", "lib", "core", "pipeline-add-url.ts"), "utf8");
  assert.doesNotMatch(src, /jobs\\\/view|linkedin\\\.com|currentJobId"\)/, "no LinkedIn parser restated in web/");
  assert.match(loader, /"lib", "linkedin-url\.mjs"/, "the live core module is what pipeline-add-url.ts loads");
});

test("a trailing-dot LinkedIn host gets the same rules as the plain host", () => {
  // The core's canonical key folds the dot (lib/linkedin-url.mjs), so the
  // posting is reduced to /jobs/view/{id} and a non-posting page is refused.
  const posting = offerFor(`https://www.linkedin.com./jobs/view/${ID}/?trk=x`);
  assert.equal(posting.ok, true);
  assert.equal(posting.linkedIn, true);
  assert.equal(posting.url, offerFor(`https://www.linkedin.com/jobs/view/${ID}`).url);
  assert.deepEqual(offerFor("https://www.linkedin.com./feed/"), { ok: false, error: ADD_URL_LINKEDIN_NOT_POSTING });
  // A lookalike host stays an ordinary URL.
  const lookalike = offerFor(`https://linkedin.com.evil.example/jobs/view/${ID}`);
  assert.equal(lookalike.linkedIn, false);
  // Only one trailing dot is folded: a double dot is not LinkedIn.
  const doubled = offerFor(`https://www.linkedin.com../jobs/view/${ID}`);
  assert.equal(doubled.ok === true && doubled.linkedIn, false);
});

test("a LinkedIn page that is not one posting is refused", () => {
  for (const raw of ["https://www.linkedin.com/company/acme/jobs/", "https://www.linkedin.com/jobs/search/?keywords=engineer"]) {
    assert.deepEqual(offerFor(raw), { ok: false, error: ADD_URL_LINKEDIN_NOT_POSTING }, raw);
  }
});

test("what the core will not take as a posting URL is refused", () => {
  for (const raw of ["ftp://example.com/job", "https://user:pw@example.com/job", "https://example.com/a b", "example.com/job", "javascript:alert(1)"]) {
    assert.deepEqual(offerFor(raw), { ok: false, error: ADD_URL_INVALID }, raw);
  }
});

test("the request carries one url string and nothing else", () => {
  assert.deepEqual(parseAddUrlRequest({ url: " https://example.com/j ", evaluate: true, dataRoot: "/etc" }), { url: "https://example.com/j" });
  assert.ok("error" in parseAddUrlRequest({}));
  assert.ok("error" in parseAddUrlRequest({ url: 42 }));
  assert.ok("error" in parseAddUrlRequest({ url: "   " }));
  assert.ok("error" in parseAddUrlRequest({ url: `https://example.com/${"x".repeat(5000)}` }));
  assert.ok("error" in parseAddUrlRequest(["https://example.com/j"]));
  assert.ok("error" in parseAddUrlRequest(null));
});

test("a LinkedIn add says evaluation needs the pasted JD or the employer URL", () => {
  assert.equal(addUrlMessage({ added: true, linkedIn: false }), "Added to your inbox.");
  assert.match(addUrlMessage({ added: true, linkedIn: true }), /paste its job description text or the employer's own posting URL/);
  assert.match(addUrlMessage({ added: false, linkedIn: true }), /^Already in your pipeline/);
  assert.ok(addUrlMessage({ added: false, linkedIn: true }).endsWith(ADD_URL_LINKEDIN_NOTE));
});

// ── Route, real writer ───────────────────────────────────────────────────

const dataRoot = mkdtempSync(join(tmpdir(), "co-add-url-data-"));
let POST;
let formatPipelineOffer;

before(async () => {
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  // These point past the data root.
  for (const name of ["CAREER_OPS_PIPELINE", "CAREER_OPS_SCAN_HISTORY", "CAREER_OPS_PORTALS"]) delete process.env[name];
  ({ POST } = await import("../../src/app/api/pipeline/add-url/route.ts"));
  ({ formatPipelineOffer } = await import("../../../scan.mjs"));
});

// Not restored, as in pipeline-capture-route.test.mjs: this file has its own
// process, and a write after a failed test must not reach real data.
after(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

function post(body) {
  return POST(new Request("http://127.0.0.1/api/pipeline/add-url", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

const pipelinePath = () => join(dataRoot, "data", "pipeline.md");
const pipeline = () => readFileSync(pipelinePath(), "utf8");
const history = () => readFileSync(join(dataRoot, "data", "scan-history.tsv"), "utf8");

test("a LinkedIn URL is written as the scanner's own row, with nothing fetched", async () => {
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched += 1;
    throw new Error("no fetch on add");
  };
  let res;
  try {
    res = await post({ url: `https://www.linkedin.com/jobs/view/${ID}/?trk=public_jobs&refId=abc&trackingId=xyz` });
  } finally {
    globalThis.fetch = realFetch;
  }
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(fetched, 0, "the posting is never opened on add (#4121)");
  assert.deepEqual({ ok: data.ok, added: data.added, linkedIn: data.linkedIn, url: data.url },
    { ok: true, added: true, linkedIn: true, url: `https://www.linkedin.com/jobs/view/${ID}` });
  assert.match(data.message, /employer's own posting URL/);

  const row = formatPipelineOffer({ url: `https://www.linkedin.com/jobs/view/${ID}`, company: "", title: "", source: "web-url" });
  const lines = pipeline().split("\n");
  assert.equal(lines.filter((l) => l === row).length, 1, `exactly the core's row:\n${pipeline()}`);
  assert.ok(lines.indexOf(row) < lines.indexOf("## Processed"), "under ## Pending");
  assert.match(history(), new RegExp(`linkedin\\.com/jobs/view/${ID}\\t.*\\tadded\\t`));
  assert.doesNotMatch(pipeline(), /trk=|refId=|trackingId=/);
  const listed = parseInbox(pipeline()).find((job) => job.url === `https://www.linkedin.com/jobs/view/${ID}`);
  assert.ok(listed && !listed.done, "the Pipeline inbox lists it as pending");
});

test("the same posting by another link is a duplicate the core's dedup catches", async () => {
  const before = pipeline();
  for (const url of [
    `https://www.linkedin.com/comm/jobs/view/${ID}?trk=eml-job_card`,
    `https://www.linkedin.com/jobs/search/?currentJobId=${ID}`,
  ]) {
    const res = await post({ url });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(data.added, false, url);
    assert.match(data.message, /^Already in your pipeline/);
  }
  assert.equal(pipeline(), before, "nothing written");
});

test("an employer URL lands stripped of tracking, and its tracked twin is a duplicate", async () => {
  const res = await post({ url: "https://jobs.ashbyhq.com/acme/7777?utm_source=linkedin&utm_campaign=x" });
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.added, true);
  assert.equal(data.linkedIn, false);
  assert.equal(data.message, "Added to your inbox.");
  assert.ok(pipeline().split("\n").includes(formatPipelineOffer({ url: "https://jobs.ashbyhq.com/acme/7777", company: "", title: "" })));

  const before = pipeline();
  const again = await (await post({ url: "https://jobs.ashbyhq.com/acme/7777/?gclid=abc" })).json();
  assert.equal(again.added, false);
  assert.equal(pipeline(), before);
});

test("a posting that was saved is reported as added when only the scan history fails", async (t) => {
  // A folder where scan-history.tsv belongs: the pipeline write goes through
  // and the history write after it cannot.
  const root = mkdtempSync(join(tmpdir(), "co-add-url-blocked-"));
  mkdirSync(join(root, "data", "scan-history.tsv"), { recursive: true });
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    process.env.CAREER_OPS_ROOT = dataRoot;
    rmSync(root, { recursive: true, force: true });
  });
  const res = await post({ url: "https://jobs.ashbyhq.com/acme/9999" });
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.deepEqual({ ok: data.ok, added: data.added }, { ok: true, added: true });
  assert.equal(data.message, "Added to your inbox. The scan history could not be updated.");
  assert.match(readFileSync(join(root, "data", "pipeline.md"), "utf8"), /^- \[ \] .*\/acme\/9999/m);
});

test("a refused URL or a malformed body is a 400 and writes nothing", async () => {
  const before = pipeline();
  for (const body of [{ url: "ftp://example.com/job" }, { url: "https://www.linkedin.com/feed/" }, {}, "not json", { url: 7 }]) {
    const res = await post(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).ok, false);
  }
  assert.equal(pipeline(), before);
});

test("a data-only checkout answers with an error, not a silent no-op", async () => {
  const empty = mkdtempSync(join(tmpdir(), "co-add-url-nocore-"));
  const saved = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_CODE_ROOT = empty;
  try {
    const { addUrlToPipeline } = await import("../../src/lib/core/pipeline-add-url.ts");
    const result = await addUrlToPipeline("https://jobs.ashbyhq.com/acme/8888");
    assert.equal(result.ok, false);
    assert.match(result.error, /data-only/);
  } finally {
    process.env.CAREER_OPS_CODE_ROOT = saved;
    rmSync(empty, { recursive: true, force: true });
  }
  assert.ok(existsSync(pipelinePath()));
  assert.doesNotMatch(pipeline(), /8888/);
});

// ── Where the form lives ─────────────────────────────────────────────────

test("the form is on the Pipeline page only, and never starts an evaluation", () => {
  const view = readFileSync(join(WEB, "src", "components", "pipeline-view.tsx"), "utf8");
  assert.match(view, /<PipelineAddUrl \/>/);
  for (const file of ["quick-evaluate.tsx", join("home", "today-dashboard.tsx"), join("home", "first-run-home.tsx")]) {
    assert.doesNotMatch(readFileSync(join(WEB, "src", "components", file), "utf8"), /PipelineAddUrl|pipeline\/add-url/, file);
  }
  const form = readFileSync(join(WEB, "src", "components", "pipeline-add-url.tsx"), "utf8");
  assert.match(form, /fetch\("\/api\/pipeline\/add-url"/);
  assert.doesNotMatch(form, /startJob|linkedInJobId|linkedin-url|jobs\\\/view/, "no worker, and no LinkedIn parsing in the client");
});
